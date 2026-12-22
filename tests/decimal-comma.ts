import { print, service } from "ziran";
import { set_number_locale } from "./locale.c";

/** Run with: ziran run tests/decimal-comma.ts */
export function main() {
  const found = ["de_DE.UTF-8", "es_PY.UTF-8", "es_ES.UTF-8", "fr_FR.UTF-8"].find(
    (name) => set_number_locale(name) === name
  );
  if (!found) {
    throw new Error("this test needs an installed locale with a decimal comma");
  }
  const request = service("taskmgr");
  request("snapshot");
  const lines = request("snapshot")!.split("\n");
  const total = lines[0].split("\t");
  const loads = lines
    .filter((line) => line.startsWith("p\t"))
    .map((line) => line.split("\t")[4]);
  for (const value of [total[1], total[2], ...loads]) {
    if (!/^\d+\.\d$/.test(value)) {
      throw new Error(`${found}: "${value}" is not a number with a decimal point`);
    }
  }
  print(`PASS ${loads.length} processes with a decimal point under ${found}`);
}
