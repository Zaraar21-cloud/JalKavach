// Only share the current target coordinates with Maps, never the resident record.
export function pickupLink(kind, point, via = []) {
  const valid = p => p && Number.isFinite(p.lat) && Math.abs(p.lat) <= 90 &&
    Number.isFinite(p.lng) && Math.abs(p.lng) <= 180;
  const target = via.length ? via[0] : point;
  if (!valid(point) || !valid(target)) return null;
  const pin = encodeURIComponent(target.lat + "," + target.lng);
  const name = via.length ? "waypoint" : "pickup";
  if (kind === "team") return {
    href: "https://www.google.com/maps/dir/?api=1&destination=" + pin + "&dir_action=navigate",
    label: "Navigate to " + name,
  };
  return {
    href: "https://www.google.com/maps/search/?api=1&query=" + pin,
    label: "Open " + name + " pin",
  };
}
