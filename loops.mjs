// The measure script emits a fixed schema with no quoted values.
export function parseLoops(csv) {
  const [head, ...lines] = csv.trim().split(/\r?\n/);
  const keys = head.split(",");
  return lines.map((line) => Object.fromEntries(line.split(",").map((value, index) => [keys[index], value])));
}
