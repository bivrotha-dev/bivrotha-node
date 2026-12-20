// The id of a conversion your page's ad pixel also reports (IN-37): Meta's `eventID`, TikTok's
// `event_id`, Snap's `event_id`. The ad destinations send it to the platform as the event id in
// place of the Bivrotha event id, so the platform counts the browser event and the server event
// once. It travels as the attribute `$dedupe_id`; spread it into the attributes of the event:
//
//   bv.track("purchase", { order_id, value, currency, ...dedupeAttrs(pixelEventId) }, subject);
const MAX = 256;

/** The attribute that carries a pixel's event id; throws a TypeError unless it is 1 to 256 characters. */
export function dedupeAttrs(dedupeId: string): { $dedupe_id: string } {
  if (typeof dedupeId !== "string" || dedupeId === "" || dedupeId.length > MAX)
    throw new TypeError(`dedupeId is 1 to ${MAX} characters`);
  return { $dedupe_id: dedupeId };
}
