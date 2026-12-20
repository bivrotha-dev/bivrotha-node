/** One owner or brand in the exposure report (RC-55). */
export interface ExposureValue {
  value: string;
  /** Impressions: the item ids of `recommendation_shown` events. */
  shown: number;
  /** Of `shown`, the impressions the slot's exploration positions added (`exploredItemIds`). */
  explored: number;
  clicked: number;
  converted: number;
  /** Revenue of the conversions, per currency; `amount` is a decimal string. */
  revenue: Array<{ currency: string; amount: string }>;
  /** `shown` over the period's total, 0 to 1. */
  shareOfShown: number;
  /** `clicked` per `shown`; null when never shown. */
  ctr: number | null;
}

/** How unevenly the impressions of the period are spread over every value, not only the page. */
export interface ExposureConcentration {
  values: number;
  /** Share of all impressions held by the top 1 % of the values (at least one). */
  top1PctShare: number;
  top10PctShare: number;
  /** 0 when every value has the same count, towards 1 when one takes everything. */
  gini: number;
  /** The sum of the squared shares: 1/values for equal counts, 1 for one value. */
  hhi: number;
  /** Cumulative share held by the smallest 5 %, 10 %, ... 100 % of the values. */
  lorenz: number[];
}

/** GET /recommend/report/exposure. */
export interface ExposureReport {
  from: string;
  to: string;
  slot: string | null;
  field: "owner" | "brand";
  total: { shown: number; clicked: number; converted: number };
  values: ExposureValue[];
  concentration: ExposureConcentration;
  /** Send it as `cursor` for the next page; null on the last. */
  nextCursor: string | null;
}

/** What `recommend.exposureReport` takes. */
export interface ExposureReportQuery {
  /** Only this slot; default every slot. */
  slot?: string;
  /** Default `owner`. */
  field?: "owner" | "brand";
  /** ISO 8601 instants; default the last 30 days. Counted in whole UTC days. */
  from?: string;
  to?: string;
  /** Values per page, 1 to 200 (default 50). */
  limit?: number;
  cursor?: string;
}
