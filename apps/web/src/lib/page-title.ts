/** App name in every browser tab title: "Stock · WMS". */
export const APP_NAME = 'WMS';

/** id of the <main> element in every layout: the skip link's target. */
export const MAIN_ID = 'main';

/** "Stock · WMS" from the page's heading; "WMS" when there is none. */
export function titleFor(heading: string | null | undefined): string {
  const text = heading?.replace(/\s+/g, ' ').trim();
  return text ? `${text} · ${APP_NAME}` : APP_NAME;
}
