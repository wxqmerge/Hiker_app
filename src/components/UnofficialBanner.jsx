import { useState, useEffect } from 'react';
import { getGroupDisclaimer, getGroupHomeUrl, getConfigVersion, subscribeConfigChange } from '../utils/config';

/**
 * Loud red strip for groups whose data we only mirror (ramblers): the app
 * is UNOFFICIAL and may be missing or out of date. Sits at the very top of
 * the page, ABOVE the sticky header, so it is the first thing you see but
 * scrolls away and never interferes with the app. Clicking it opens the
 * official club website in a new tab. Renders nothing for groups without a
 * disclaimer (sothh owns its own app). Subscribes to config changes because
 * groupConfig.name arrives asynchronously from /api/config.
 */
export default function UnofficialBanner() {
  const [, setConfigVersion] = useState(getConfigVersion);

  useEffect(() => subscribeConfigChange(() => setConfigVersion(getConfigVersion())), []);

  const disclaimer = getGroupDisclaimer();
  if (!disclaimer) return null;

  const homeUrl = getGroupHomeUrl();
  const cls = 'block w-full bg-red-700 px-3 py-1.5 text-center text-xs font-medium leading-snug text-white transition-colors hover:bg-red-800 sm:text-sm';
  const inner = (
    <>
      <span className="font-extrabold tracking-wide">UNOFFICIAL</span>
      <span className="mx-1">—</span>
      {disclaimer}
      {homeUrl && (
        <span className="ml-1 whitespace-nowrap font-semibold underline underline-offset-2">
          Go to the official site ↗
        </span>
      )}
    </>
  );

  return (
    <div role="alert" className="w-full">
      {homeUrl ? (
        <a
          href={homeUrl}
          target="_blank"
          rel="noopener noreferrer"
          title="Open the official club website in a new tab"
          className={cls}
        >
          {inner}
        </a>
      ) : (
        <div className={cls}>{inner}</div>
      )}
    </div>
  );
}
