// Unit circle, parallel incident light along +x. P0 is the entry point.
// Each chord subtends 2θ - π. The nth return is tangent to its caustic
// at the fraction (2n-1)/(4n) along the outgoing segment.
export function wall(theta: number, n: number) {
  const a = theta + (n - 1) * (2 * theta - Math.PI);
  return { x: Math.cos(a), y: Math.sin(a) };
}

export function ray(theta: number, n: number) {
  const p = wall(theta, n), q = wall(theta, n + 1);
  const k = (2*n - 1) / (4*n);
  return { p, q, focus: { x: p.x + k*(q.x-p.x), y: p.y + k*(q.y-p.y) } };
}
