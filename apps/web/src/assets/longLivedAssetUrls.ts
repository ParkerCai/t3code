import { useMessages } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import {
  type AssetUrlState,
  assetUrlStateFromResult,
  blockedAssetUrlState,
  EMPTY_ASSET_URL_ATOM,
} from "@t3tools/client-runtime/state/assets";
import type { AssetCreateUrlResult, AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useId } from "react";

import { assetEnvironment } from "~/state/assets";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { usePreparedConnection } from "~/state/session";

type AssetUrlTarget = {
  readonly environmentId: EnvironmentId;
  readonly input: { readonly resource: AssetResource };
};

// The key is built below from typed values; the server, not a render, rejects an invalid resource.
const parseAssetUrlKey = (key: string) =>
  JSON.parse(key) as readonly [EnvironmentId, AssetResource, string];

/**
 * Asset URLs for documents that cannot report a failed load, such as frames. A
 * cached URL with `minLifeMs` left is reused; one closer to expiry is re-minted, and so is one
 * that could not be minted before.
 * A node waits for at most one mint, so a skewed client clock cannot mint on every update.
 */
export function makeLongLivedAssetUrlFamily(
  createUrl: (
    target: AssetUrlTarget,
  ) => Atom.Atom<AsyncResult.AsyncResult<AssetCreateUrlResult, unknown>>,
  options: { readonly minLifeMs: number; readonly now?: () => number },
) {
  const now = options.now ?? Date.now;
  const family = Atom.family((key: string) => {
    const [environmentId, resource] = parseAssetUrlKey(key);
    const query = createUrl({ environmentId, input: { resource } });
    return Atom.transform(
      query,
      (get) => {
        const current = get.once(query);
        let minting = current._tag === "Initial";
        const mint = () => {
          minting = true;
          get.refresh(query);
          return AsyncResult.initial<AssetCreateUrlResult, unknown>(true);
        };
        const settle = (
          value: AsyncResult.AsyncResult<AssetCreateUrlResult, unknown>,
        ): AsyncResult.AsyncResult<AssetCreateUrlResult, unknown> => {
          if (value._tag === "Initial") return value;
          if (value._tag === "Failure") return minting || value.waiting ? value : mint();
          const lasts = value.value.expiresAt - now() > options.minLifeMs;
          // An expiring URL must not be handed out while its successor mints,
          // whichever reader started the mint.
          if (value.waiting) return lasts ? value : AsyncResult.initial(true);
          return minting || lasts ? value : mint();
        };
        get.subscribe(query, (value) => get.setSelf(settle(value)));
        return settle(current);
      },
      { initialValueTarget: query },
      // Each mount gets its own node, so a mount may mint again while an earlier one still shows
      // that its mint failed.
    ).pipe(Atom.setIdleTTL(0));
  });
  return (target: AssetUrlTarget, mountId: string) =>
    family(JSON.stringify([target.environmentId, target.input.resource, mountId]));
}

const longLivedAssetUrl = makeLongLivedAssetUrlFamily(assetEnvironment.createUrl, {
  minLifeMs: 5 * 60_000,
});

const mintedOnMountAssetUrl = makeLongLivedAssetUrlFamily(assetEnvironment.createUrl, {
  minLifeMs: Number.POSITIVE_INFINITY,
});

/**
 * Pass a null environment once the URL is adopted, so later mints do not re-render. A media file's
 * URL dies when another file takes its path, so each mount gets a new one.
 */
export function useLongLivedAssetUrl(
  environmentId: EnvironmentId | null,
  resource: AssetResource,
): AssetUrlState {
  const mountId = useId();
  const blocked = blockedAssetUrlState(
    resource,
    useFilesystemReadAccess(environmentId, useMessages()),
  );
  const preparedConnection = usePreparedConnection(environmentId);
  const result = useAtomValue(
    blocked !== null || environmentId === null
      ? EMPTY_ASSET_URL_ATOM
      : (resource._tag === "media-file" ? mintedOnMountAssetUrl : longLivedAssetUrl)(
          { environmentId, input: { resource } },
          mountId,
        ),
  );
  if (blocked !== null) return blocked;
  return assetUrlStateFromResult(
    result,
    preparedConnection._tag === "Some" ? preparedConnection.value.httpBaseUrl : null,
  );
}
