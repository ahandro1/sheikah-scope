import { useEffect, useState } from 'react';
import * as ExpoNetwork from 'expo-network';

/**
 * True when the device has no reachable internet connection. Drives the map's
 * UrlTile `offlineMode` prop so the native tile overlay serves cached /
 * downloaded tiles instead of blanking on failed requests.
 *
 * Defaults to false (assume online) until the first reading arrives.
 */
export function useIsOffline(): boolean {
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    let mounted = true;

    ExpoNetwork.getNetworkStateAsync()
      .then((state) => {
        if (mounted) setOffline(state.isInternetReachable === false);
      })
      .catch(() => {
        // Can't determine state — leave the assumed-online default.
      });

    const sub = ExpoNetwork.addNetworkStateListener((state) => {
      setOffline(state.isInternetReachable === false);
    });

    return () => {
      mounted = false;
      sub.remove();
    };
  }, []);

  return offline;
}
