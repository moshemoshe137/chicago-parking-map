const PERMIT_CSV_URL =
  "https://data.cityofchicago.org/api/views/u9xt-hiju/rows.csv?accessType=DOWNLOAD";
const CENTERLINE_URL =
  "https://raw.githubusercontent.com/Chicago/osd-street-center-line/master/data/Transportation.geojson";

const map = L.map("map", { preferCanvas: true }).setView([41.84, -87.68], 11);
L.tileLayer("https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png", {
  maxZoom: 20,
  attribution: "&copy; OpenStreetMap contributors &copy; CARTO",
}).addTo(map);

const controls = {
  status: document.querySelector("#status"),
  zone: document.querySelector("#zone"),
  ward: document.querySelector("#ward"),
  buffer: document.querySelector("#buffer"),
  search: document.querySelector("#search"),
  visibleCount: document.querySelector("#visible-count"),
  zoneCount: document.querySelector("#zone-count"),
  matchedCount: document.querySelector("#matched-count"),
  fallbackCount: document.querySelector("#fallback-count"),
  unmatchedCount: document.querySelector("#unmatched-count"),
};

let parkingZones = { type: "FeatureCollection", features: [] };
let layer;

function clean(value) {
  return value == null ? "" : String(value).trim().toUpperCase();
}

function streetName(value) {
  return clean(value).replace("`", "");
}

function numberValue(value) {
  return value == null || value === "" ? 0 : Number.parseInt(value, 10);
}

function key(parts) {
  return parts.join("\t");
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];

    if (char === '"' && quoted && next === '"') {
      field += '"';
      index += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      row.push(field);
      field = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && next === "\n") {
        index += 1;
      }
      row.push(field);
      if (row.some((value) => value !== "")) {
        rows.push(row);
      }
      row = [];
      field = "";
    } else {
      field += char;
    }
  }

  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }

  const headers = rows.shift();
  return rows.map((values) =>
    Object.fromEntries(headers.map((header, index) => [header, values[index]])),
  );
}

function overlaps(lowA, highA, lowB, highB) {
  const permitLow = Math.min(lowA, highA);
  const permitHigh = Math.max(lowA, highA);
  const lineLow = Math.min(lowB, highB);
  const lineHigh = Math.max(lowB, highB);
  return permitLow <= lineHigh && lineLow <= permitHigh;
}

function rangeDistance(lowA, highA, lowB, highB) {
  const permitLow = Math.min(lowA, highA);
  const permitHigh = Math.max(lowA, highA);
  const lineLow = Math.min(lowB, highB);
  const lineHigh = Math.max(lowB, highB);

  if (overlaps(permitLow, permitHigh, lineLow, lineHigh)) return 0;
  if (permitHigh < lineLow) return lineLow - permitHigh;
  return permitLow - lineHigh;
}

function lineRanges(properties) {
  const ranges = [];
  const leftLow = numberValue(properties.LOGICLF);
  const leftHigh = numberValue(properties.LOGICLT);
  const rightLow = numberValue(properties.LOGICRF);
  const rightHigh = numberValue(properties.LOGICRT);

  if (leftLow || leftHigh) {
    ranges.push([clean(properties.L_PARITY), leftLow, leftHigh]);
  }
  if (rightLow || rightHigh) {
    ranges.push([clean(properties.R_PARITY), rightLow, rightHigh]);
  }
  return ranges;
}

function permitKey(row) {
  return key([
    clean(row["STREET DIRECTION"]),
    streetName(row["STREET NAME"]),
    clean(row["STREET TYPE"]),
  ]);
}

function centerlineKey(properties) {
  return key([
    clean(properties.PRE_DIR),
    clean(properties.STREET_NAM),
    clean(properties.STREET_TYP),
  ]);
}

function possiblePermitKeys(row, streetTypes) {
  const direction = clean(row["STREET DIRECTION"]);
  const name = streetName(row["STREET NAME"]);
  const streetType = clean(row["STREET TYPE"]);
  const keys = [key([direction, name, streetType])];

  if (name === "LINCOLN PARK WEST" && streetType === "") {
    keys.push(key([direction, "LINCOLN PARK", ""]));
  }
  if (name === "OLD HARLEM" && streetType === "AVE") {
    keys.push(key([direction, "HARLEM", streetType]));
  }

  const availableTypes = streetTypes.get(key([direction, name])) || new Set();
  if (availableTypes.size === 1) {
    keys.push(key([direction, name, [...availableTypes][0]]));
  }

  return [...new Set(keys)];
}

function matchingLines(row, centerlineIndex, streetTypes) {
  const low = numberValue(row["ADDRESS RANGE - LOW"]);
  const high = numberValue(row["ADDRESS RANGE - HIGH"]);
  const parity = clean(row.ODD_EVEN);
  const rawKey = permitKey(row);
  const exactMatches = [];
  const seenObjectIds = new Set();

  for (const permitKeyValue of possiblePermitKeys(row, streetTypes)) {
    const matchMethod = permitKeyValue === rawKey ? "exact" : "normalized street key";
    for (const line of centerlineIndex.get(permitKeyValue) || []) {
      if (
        !lineRanges(line.properties).some(
          ([lineParity, lineLow, lineHigh]) =>
            parity === lineParity && overlaps(low, high, lineLow, lineHigh),
        )
      ) {
        continue;
      }

      const objectId = line.properties.OBJECTID;
      if (seenObjectIds.has(objectId)) continue;
      seenObjectIds.add(objectId);
      exactMatches.push([line, matchMethod]);
    }
  }

  if (exactMatches.length) {
    return {
      matches: exactMatches,
      fallbackUsed: exactMatches.some(([, method]) => method !== "exact"),
    };
  }

  const parityCandidates = [];
  const anyParityCandidates = [];
  for (const permitKeyValue of possiblePermitKeys(row, streetTypes)) {
    for (const line of centerlineIndex.get(permitKeyValue) || []) {
      for (const [lineParity, lineLow, lineHigh] of lineRanges(line.properties)) {
        const distance = rangeDistance(low, high, lineLow, lineHigh);
        const candidate = [distance, line];
        if (parity === lineParity) {
          parityCandidates.push(candidate);
        } else {
          anyParityCandidates.push(candidate);
        }
      }
    }
  }

  if (parityCandidates.length) {
    parityCandidates.sort((left, right) => left[0] - right[0]);
    return {
      matches: [[parityCandidates[0][1], "closest address range"]],
      fallbackUsed: true,
    };
  }
  if (anyParityCandidates.length) {
    anyParityCandidates.sort((left, right) => left[0] - right[0]);
    return {
      matches: [[anyParityCandidates[0][1], "closest any side"]],
      fallbackUsed: true,
    };
  }
  return { matches: [], fallbackUsed: false };
}

function hexColor(zone) {
  let seed = 0;
  for (let index = 0; index < zone.length; index += 1) {
    seed += (index + 7) * zone.charCodeAt(index);
  }
  return `hsl(${seed % 360}, 78%, 42%)`;
}

function popup(properties) {
  const wardText =
    properties.ward_low === properties.ward_high
      ? properties.ward_low
      : `${properties.ward_low}-${properties.ward_high}`;
  return `
          <span class="popup-title">Zone ${properties.zone}</span>
          <strong>${properties.street}</strong><br>
          ${properties.low}-${properties.high}, ${properties.side} side<br>
          Matched to ${properties.matched_street} (${properties.match_method})<br>
          Ward ${wardText} · Buffer: ${properties.buffer || "blank"}<br>
          Source row ${properties.row_id}
        `;
}

function filteredFeatures() {
  const streetNeedle = controls.search.value.trim().toUpperCase();
  return parkingZones.features.filter((feature) => {
    const properties = feature.properties;
    if (controls.zone.value && properties.zone !== controls.zone.value) {
      return false;
    }
    if (controls.buffer.value && properties.buffer !== controls.buffer.value) {
      return false;
    }
    if (
      controls.ward.value &&
      properties.ward_low !== controls.ward.value &&
      properties.ward_high !== controls.ward.value
    ) {
      return false;
    }
    if (streetNeedle && !properties.street.includes(streetNeedle)) {
      return false;
    }
    return true;
  });
}

function render() {
  const features = filteredFeatures();
  if (layer) layer.remove();
  layer = L.geoJSON(
    { type: "FeatureCollection", features },
    {
      style: (feature) => ({
        color: feature.properties.color,
        opacity: 0.78,
        weight: 4,
      }),
      onEachFeature: (feature, segment) => {
        segment.bindPopup(popup(feature.properties));
      },
    },
  ).addTo(map);

  controls.visibleCount.textContent = features.length.toLocaleString();
  if (features.length) {
    map.fitBounds(layer.getBounds(), { padding: [26, 26], maxZoom: 15 });
  }
}

function populateSelect(select, values, label) {
  select.replaceChildren(new Option(label, ""));
  for (const value of values) {
    select.append(
      new Option(select === controls.ward ? `Ward ${value}` : value, value),
    );
  }
}

function buildMapData(permitRows, centerlines) {
  const activeRows = permitRows.filter((row) => clean(row.STATUS) === "ACTIVE");
  const centerlineIndex = new Map();
  const streetTypes = new Map();

  for (const feature of centerlines.features) {
    const lineKey = centerlineKey(feature.properties);
    const nameKey = key([
      clean(feature.properties.PRE_DIR),
      clean(feature.properties.STREET_NAM),
    ]);

    if (!centerlineIndex.has(lineKey)) centerlineIndex.set(lineKey, []);
    centerlineIndex.get(lineKey).push(feature);

    if (!streetTypes.has(nameKey)) streetTypes.set(nameKey, new Set());
    streetTypes.get(nameKey).add(clean(feature.properties.STREET_TYP));
  }

  const features = [];
  const matchedRowIds = new Set();
  let fallbackRows = 0;

  for (const row of activeRows) {
    const result = matchingLines(row, centerlineIndex, streetTypes);
    if (!result.matches.length) continue;

    matchedRowIds.add(row["ROW ID"]);
    if (result.fallbackUsed) fallbackRows += 1;

    for (const [line, matchMethod] of result.matches) {
      const matchedStreet = centerlineKey(line.properties)
        .split("\t")
        .filter(Boolean)
        .join(" ");
      const zone = clean(row.ZONE);

      features.push({
        type: "Feature",
        geometry: line.geometry,
        properties: {
          row_id: row["ROW ID"],
          zone,
          side: clean(row.ODD_EVEN),
          low: numberValue(row["ADDRESS RANGE - LOW"]),
          high: numberValue(row["ADDRESS RANGE - HIGH"]),
          street: [
            clean(row["STREET DIRECTION"]),
            streetName(row["STREET NAME"]),
            clean(row["STREET TYPE"]),
          ]
            .filter(Boolean)
            .join(" "),
          matched_street: matchedStreet,
          match_method: matchMethod,
          buffer: clean(row.BUFFER),
          ward_low: clean(row["WARD - LOW"]),
          ward_high: clean(row["WARD - HIGH"]),
          color: hexColor(zone),
        },
      });
    }
  }

  return {
    activeRows,
    features,
    fallbackRows,
    matchedRows: matchedRowIds.size,
    unmatchedRows: activeRows.length - matchedRowIds.size,
  };
}

async function loadData() {
  const [permitResponse, centerlineResponse] = await Promise.all([
    fetch(PERMIT_CSV_URL),
    fetch(CENTERLINE_URL),
  ]);
  if (!permitResponse.ok || !centerlineResponse.ok) {
    throw new Error("Could not load one of the public data sources.");
  }

  controls.status.textContent = "Parsing and matching street segments...";
  const [permitText, centerlines] = await Promise.all([
    permitResponse.text(),
    centerlineResponse.json(),
  ]);

  const permitRows = parseCsv(permitText);
  const result = buildMapData(permitRows, centerlines);
  parkingZones = { type: "FeatureCollection", features: result.features };

  const zones = [
    ...new Set(result.activeRows.map((row) => clean(row.ZONE)).filter(Boolean)),
  ].sort((left, right) => Number(left) - Number(right));
  const wards = [
    ...new Set(
      result.activeRows.map((row) => clean(row["WARD - LOW"])).filter(Boolean),
    ),
  ].sort((left, right) => Number(left) - Number(right));

  populateSelect(controls.zone, zones, "All zones");
  populateSelect(controls.ward, wards, "All wards");
  controls.zoneCount.textContent = zones.length.toLocaleString();
  controls.matchedCount.textContent = result.matchedRows.toLocaleString();
  controls.fallbackCount.textContent = result.fallbackRows.toLocaleString();
  controls.unmatchedCount.textContent = result.unmatchedRows.toLocaleString();
  controls.status.textContent = `Loaded ${result.matchedRows.toLocaleString()} active permit rows.`;

  for (const control of [
    controls.zone,
    controls.ward,
    controls.buffer,
    controls.search,
  ]) {
    control.disabled = false;
  }

  render();
}

[controls.zone, controls.ward, controls.buffer].forEach((control) =>
  control.addEventListener("change", render),
);
controls.search.addEventListener("input", render);

loadData().catch((error) => {
  controls.status.textContent = `Map data failed to load: ${error.message}`;
});
