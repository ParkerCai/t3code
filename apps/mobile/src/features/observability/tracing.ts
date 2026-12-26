import * as RelayTracing from "@t3tools/shared/relayTracing";

// Keep the runtime's layer contract without reading Expo session identifiers or upload settings.
export function layerFromConfig(config: RelayTracing.RelayClientTracingConfig | null) {
  return RelayTracing.layer(config, {
    serviceName: "t3code-mobile",
    runtime: "react-native",
    serviceInstanceId: "local",
    client: "mobile",
  });
}

export const layer = layerFromConfig(null);
