import argparse
import csv
import json
from pathlib import Path
from typing import cast
from urllib.request import urlopen

PERMIT_CSV_URL = (
    "https://data.cityofchicago.org/api/views/u9xt-hiju/rows.csv?accessType=DOWNLOAD"
)
CENTERLINE_URL = (
    "https://raw.githubusercontent.com/Chicago/osd-street-center-line/master/"
    "data/Transportation.geojson"
)

CsvRow = dict[str, str]
Properties = dict[str, object]
Feature = dict[str, object]
FeatureMatch = tuple[Feature, str]


def clean(value: object) -> str:
    return "" if value is None else str(value).strip().upper()


def street_name(value: object) -> str:
    return clean(value).replace("`", "")


def number(value: object) -> int:
    if value in (None, ""):
        return 0
    return int(float(str(value)))


def read_text(source: str) -> str:
    if source.startswith(("http://", "https://")):
        with urlopen(source) as response:
            return response.read().decode("utf-8-sig")
    return Path(source).read_text(encoding="utf-8-sig")


def read_json(source: str) -> dict[str, object]:
    if source.startswith(("http://", "https://")):
        with urlopen(source) as response:
            return cast(
                "dict[str, object]",
                json.loads(response.read().decode("utf-8")),
            )
    return cast(
        "dict[str, object]",
        json.loads(Path(source).read_text(encoding="utf-8")),
    )


def overlaps(low_a: int, high_a: int, low_b: int, high_b: int) -> bool:
    permit_low = min(low_a, high_a)
    permit_high = max(low_a, high_a)
    line_low = min(low_b, high_b)
    line_high = max(low_b, high_b)
    return permit_low <= line_high and line_low <= permit_high


def range_distance(low_a: int, high_a: int, low_b: int, high_b: int) -> int:
    permit_low = min(low_a, high_a)
    permit_high = max(low_a, high_a)
    line_low = min(low_b, high_b)
    line_high = max(low_b, high_b)

    if overlaps(permit_low, permit_high, line_low, line_high):
        return 0
    if permit_high < line_low:
        return line_low - permit_high
    return permit_low - line_high


def line_ranges(properties: Properties) -> list[tuple[str, int, int]]:
    ranges: list[tuple[str, int, int]] = []
    left_low = number(properties.get("LOGICLF"))
    left_high = number(properties.get("LOGICLT"))
    right_low = number(properties.get("LOGICRF"))
    right_high = number(properties.get("LOGICRT"))

    if left_low or left_high:
        ranges.append((clean(properties.get("L_PARITY")), left_low, left_high))
    if right_low or right_high:
        ranges.append((clean(properties.get("R_PARITY")), right_low, right_high))
    return ranges


def permit_key(row: CsvRow) -> tuple[str, str, str]:
    return (
        clean(row["STREET DIRECTION"]),
        street_name(row["STREET NAME"]),
        clean(row["STREET TYPE"]),
    )


def centerline_key(properties: Properties) -> tuple[str, str, str]:
    return (
        clean(properties.get("PRE_DIR")),
        clean(properties.get("STREET_NAM")),
        clean(properties.get("STREET_TYP")),
    )


def possible_permit_keys(
    row: CsvRow,
    street_types: dict[tuple[str, str], set[str]],
) -> list[tuple[str, str, str]]:
    row_key = permit_key(row)
    keys = [row_key]
    direction, name, street_type = row_key

    if name == "LINCOLN PARK WEST" and street_type == "":
        keys.append((direction, "LINCOLN PARK", ""))
    if name == "OLD HARLEM" and street_type == "AVE":
        keys.append((direction, "HARLEM", street_type))

    available_types = street_types.get((direction, name), set())
    if len(available_types) == 1:
        keys.append((direction, name, next(iter(available_types))))

    return list(dict.fromkeys(keys))


def matching_lines(
    row: CsvRow,
    centerline_index: dict[tuple[str, str, str], list[Feature]],
    street_types: dict[tuple[str, str], set[str]],
) -> tuple[list[FeatureMatch], bool]:
    low = number(row["ADDRESS RANGE - LOW"])
    high = number(row["ADDRESS RANGE - HIGH"])
    parity = clean(row["ODD_EVEN"])
    raw_key = permit_key(row)
    exact_matches: list[FeatureMatch] = []
    seen_object_ids: set[object] = set()

    for row_key in possible_permit_keys(row, street_types):
        match_method = "exact" if row_key == raw_key else "normalized street key"
        for line in centerline_index.get(row_key, []):
            properties = cast("Properties", line["properties"])
            if not any(
                parity == line_parity and overlaps(low, high, line_low, line_high)
                for line_parity, line_low, line_high in line_ranges(properties)
            ):
                continue

            object_id = properties.get("OBJECTID")
            if object_id in seen_object_ids:
                continue
            seen_object_ids.add(object_id)
            exact_matches.append((line, match_method))

    if exact_matches:
        return exact_matches, any(method != "exact" for _, method in exact_matches)

    parity_candidates: list[tuple[int, Feature, str]] = []
    any_parity_candidates: list[tuple[int, Feature, str]] = []
    for row_key in possible_permit_keys(row, street_types):
        for line in centerline_index.get(row_key, []):
            properties = cast("Properties", line["properties"])
            for line_parity, line_low, line_high in line_ranges(properties):
                distance = range_distance(low, high, line_low, line_high)
                if parity == line_parity:
                    parity_candidates.append((distance, line, "closest address range"))
                else:
                    any_parity_candidates.append((distance, line, "closest any side"))

    if parity_candidates:
        return [(min(parity_candidates, key=lambda item: item[0])[1:])], True
    if any_parity_candidates:
        return [(min(any_parity_candidates, key=lambda item: item[0])[1:])], True
    return [], False


def build_feature_collection(
    permit_rows: list[CsvRow],
    centerline_data: dict[str, object],
) -> tuple[dict[str, object], int, int, int]:
    centerline_index: dict[tuple[str, str, str], list[Feature]] = {}
    street_types: dict[tuple[str, str], set[str]] = {}

    for feature in cast("list[Feature]", centerline_data["features"]):
        properties = cast("Properties", feature["properties"])
        line_key = centerline_key(properties)
        centerline_index.setdefault(line_key, []).append(feature)
        street_types.setdefault((line_key[0], line_key[1]), set()).add(line_key[2])

    features: list[Feature] = []
    matched_row_ids: set[str] = set()
    fallback_rows = 0

    for row in permit_rows:
        row_matches, fallback_used = matching_lines(
            row,
            centerline_index,
            street_types,
        )
        if not row_matches:
            continue

        matched_row_ids.add(row["ROW ID"])
        if fallback_used:
            fallback_rows += 1

        for line, match_method in row_matches:
            properties = cast("Properties", line["properties"])
            features.append(
                {
                    "type": "Feature",
                    "geometry": line["geometry"],
                    "properties": {
                        "row_id": row["ROW ID"],
                        "zone": clean(row["ZONE"]),
                        "matched_street": " ".join(
                            part for part in centerline_key(properties) if part
                        ),
                        "match_method": match_method,
                    },
                },
            )

    return (
        {"type": "FeatureCollection", "features": features},
        len(matched_row_ids),
        fallback_rows,
        len(permit_rows) - len(matched_row_ids),
    )


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--permit-csv", default=PERMIT_CSV_URL)
    parser.add_argument("--centerlines", default=CENTERLINE_URL)
    parser.add_argument("--output")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    permit_rows = [
        row
        for row in csv.DictReader(read_text(args.permit_csv).splitlines())
        if clean(row["STATUS"]) == "ACTIVE"
    ]
    centerline_data = read_json(args.centerlines)
    feature_collection, matched_rows, fallback_rows, unmatched_rows = (
        build_feature_collection(permit_rows, centerline_data)
    )

    if args.output:
        Path(args.output).write_text(
            json.dumps(feature_collection, separators=(",", ":")),
            encoding="utf-8",
        )

    mapped_segments = len(cast("list[Feature]", feature_collection["features"]))
    print(f"Permit rows: {len(permit_rows):,}")
    print(f"Matched permit rows: {matched_rows:,}")
    print(f"Fallback matched rows: {fallback_rows:,}")
    print(f"Mapped segments: {mapped_segments:,}")
    print(f"Unmatched permit rows: {unmatched_rows:,}")


if __name__ == "__main__":
    main()
