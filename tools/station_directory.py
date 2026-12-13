"""Check station identities against the Indian Railways passenger station list (2022-12-01)."""
import argparse
import csv
import json
import re
from collections import Counter, defaultdict
from pathlib import Path

REFERENCE = Path(__file__).with_name("station_states.csv")
CATALOGUE = REFERENCE.parent.parent / "data" / "stations.json"


def station_name(name):
    words = re.sub(r"[^A-Z0-9]+", " ", name.upper()).split()
    suffixes = {"JN", "JUNCTION", "JCT", "HALT", "PH", "FLAG", "H", "STATION"}
    return "".join(word for word in words if word not in suffixes)


def reconcile(directory):
    reference = defaultdict(set)
    with REFERENCE.open(encoding="utf-8", newline="") as data:
        for row in csv.DictReader(data):
            reference[(row["code"], station_name(row["name"]))].add(row["state"])

    counts = Counter()
    unresolved = []
    groups = {}
    for source in directory["states"]:
        for station in source["stations"]:
            code = station["code"]
            name = station_name(station["name"])
            if code == "VSKP" and name in {"VISHAKAPATNAM", "VISAKHAPATNAM"}:
                station["name"] = "VISAKHAPATNAM"
                if station.get("city", "") == "VISHAKAPATNAM":
                    station["city"] = "Visakhapatnam"
                station["aliases"] = sorted(set(station.get("aliases", [])) | {"Vizag", "Vishakapatnam"})
                name = station_name(station["name"])
            matches = reference.get((code, name), set())
            state = source["name"]
            if len(matches) == 1:
                official = next(iter(matches))
                counts["matched"] += 1
                counts["moved"] += official != state
                state = official
                if code == "MAS" and state == "Tamil Nadu":
                    station["zone"] = "SR"
            else:
                unresolved.append((code, station["name"], state))
            groups.setdefault(state, []).append(station)

    directory["states"] = [
        {"slug": state.lower().replace(" ", "-"), "name": state, "count": len(stations),
         "stations": sorted(stations, key=lambda t: (t["name"].casefold(), t["code"]))}
        for state, stations in sorted(groups.items())
    ]
    print(f"{counts['matched']} matched by code and name, {counts['moved']} moved, "
          f"{len(unresolved)} require review")
    return unresolved


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true", help="apply confirmed corrections")
    parser.add_argument("--list-unresolved", action="store_true", help="list unmatched or ambiguous records")
    args = parser.parse_args()
    original = CATALOGUE.read_text(encoding="utf-8")
    data = json.loads(original)
    unresolved = reconcile(data)
    if args.list_unresolved:
        for code, name, state in sorted(unresolved):
            print(f"{code}\t{name}\t{state}")
    if data == json.loads(original):
        return
    if not args.write:
        parser.exit(1, "Directory corrections are available. Apply with --write.\n")
    updated = CATALOGUE.with_suffix(".json.tmp")
    updated.write_text(json.dumps(data, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    updated.replace(CATALOGUE)


if __name__ == "__main__":
    main()
