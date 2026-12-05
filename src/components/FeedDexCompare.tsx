import { ErrorBox, LoadingBlock } from "./widgets.tsx"
import { OverlayBandChart, Segmented } from "./PriceCharts.tsx"
import { useQuery } from "../hooks/useQuery.ts"
import { assetSymbol, peekAsset } from "../lib/directory.ts"
import { FEED_WINDOWS, fetchFeedDexHistory, type FeedWindow } from "../lib/feedCompare.ts"
import { localeTag } from "../lib/locale.ts"
import { useI18n } from "../lib/i18n.tsx"

const CER_COLOR = "#d97706"
const DEX_COLOR = "#00a186"

/** Overlay of median settlement price, CER, and DEX close for one smart asset. */
export function FeedDexCompare({
  assetId,
  backingId,
  range,
  onRange,
  globallySettled = false,
}: {
  assetId: string
  backingId: string
  range: FeedWindow
  onRange: (value: FeedWindow) => void
  globallySettled?: boolean
}) {
  const { t } = useI18n()
  const asset = peekAsset(assetId)
  const backing = peekAsset(backingId)
  const scale = 10 ** ((asset?.precision ?? 0) - (backing?.precision ?? 0))
  const query = useQuery(() => fetchFeedDexHistory(assetId, backingId, range, scale), [assetId, backingId, range, scale])
  const unit = `${assetSymbol(backingId)}/${assetSymbol(assetId)}`
  const windowLabel: Record<FeedWindow, string> = { "1d": t("24h"), "7d": t("7 days"), "30d": t("30 days"), "1y": t("1 year") }
  const data = query.data
  return (
    <div data-feed-dex-compare="">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-4">
        <div>
          <h3 className="text-sm font-semibold text-ink">{t("Feed vs DEX")}</h3>
          <p className="text-xs text-muted">
            {t("Median settlement price, core exchange rate (CER), and DEX close in {unit}.", { unit })}
            {data ? ` ${t("{n} feeds from {p} publishers in this window.", { n: data.total.toLocaleString(localeTag()), p: data.publishers })}` : ""}
          </p>
        </div>
        <Segmented
          label={t("Time window")}
          value={range}
          options={FEED_WINDOWS.map((value) => ({ value, label: windowLabel[value] }))}
          onChange={onRange}
        />
      </div>
      {globallySettled ? (
        <p className="mx-4 mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          {t("This asset is globally settled, so the feed-to-DEX comparison has limited meaning.")}
        </p>
      ) : null}
      {query.loading && !data ? <div className="p-4"><LoadingBlock lines={3} /></div> : null}
      {query.error ? <div className="p-4"><ErrorBox message={query.error} onRetry={query.reload} /></div> : null}
      {data ? (
        <OverlayBandChart
          unit={unit}
          points={data.buckets.map((bucket) => ({ time: bucket.time, value: bucket.median, low: bucket.low, high: bucket.high, count: bucket.count }))}
          overlays={[
            {
              id: "cer",
              label: "CER",
              color: CER_COLOR,
              points: data.buckets.flatMap((bucket) => (bucket.cer != null ? [{ time: bucket.time, value: bucket.cer }] : [])),
            },
            {
              id: "dex",
              label: "DEX close",
              color: DEX_COLOR,
              points: data.dex.map((row) => ({ time: row.time, value: row.price })),
            },
          ]}
        />
      ) : null}
      {data && !data.dex.length ? <p className="px-4 pb-2 text-xs text-muted">{t("No DEX trades in this window.")}</p> : null}
      <p className="px-4 pb-3 text-xs text-muted">
        {t("The median feed is not a single publisher's price.")}
        {" "}
        {t("CER is the median published core_exchange_rate in the same units when it is quoted against the backing asset; it need not match the settlement price.")}
        {" "}
        {t("DEX close comes from the node's market history for this pair. A bucket with no trades is omitted, not drawn as zero.")}
      </p>
    </div>
  )
}
