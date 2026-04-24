const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync("public/index.html", "utf8");
const script = fs.readFileSync("public/map.js", "utf8");

new vm.Script(script);

for (const expected of [
  'script src="map.js"',
  'link rel="stylesheet" href="styles.css"',
  "Chicago parking permit zones",
]) {
  if (!html.includes(expected)) {
    throw new Error(`Expected public/index.html to include ${expected}.`);
  }
}

for (const expected of [
  "data.cityofchicago.org",
  "osd-street-center-line",
  "basemaps.cartocdn.com",
]) {
  if (!script.includes(expected)) {
    throw new Error(`Expected public/map.js to include ${expected}.`);
  }
}
