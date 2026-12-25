export function commitCount(count: number) {
  return `${count} ${count === 1 ? "commit" : "commits"}`;
}
