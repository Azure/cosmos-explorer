import * as msal from "@azure/msal-browser";
import { configContext } from "../ConfigContext";

export function getRedirectBridgeUrl(): string {
  if (process.env.NODE_ENV === "development") {
    return "https://dataexplorer-dev.azurewebsites.net/redirectBridge.html";
  }
  const basePath = window.location.pathname.startsWith("/mpac/") ? "/mpac" : "";
  return `${window.location.origin}${basePath}/redirectBridge.html`;
}

export function getPostLogoutRedirectUrl(): string {
  if (process.env.NODE_ENV === "development") {
    return "https://dataexplorer-dev.azurewebsites.net/hostedExplorer.html";
  }
  const basePath = window.location.pathname.startsWith("/mpac/") ? "/mpac" : "";
  return `${window.location.origin}${basePath}`;
}

export async function getMsalInstance(): Promise<msal.PublicClientApplication> {
  const msalConfig: msal.Configuration = {
    cache: {
      cacheLocation: "localStorage",
    },
    auth: {
      authority: `${configContext.AAD_ENDPOINT}organizations`,
      clientId: "8fd88ce0-ed81-45cc-a6d9-83d81617e0b4",
      // clientId: "203f1145-856a-4232-83d4-a43568fba23d",
      redirectUri: getRedirectBridgeUrl(),
    },
  };

  const msalInstance = new msal.PublicClientApplication(msalConfig);
  await msalInstance.initialize();
  await msalInstance.handleRedirectPromise();
  return msalInstance;
}
