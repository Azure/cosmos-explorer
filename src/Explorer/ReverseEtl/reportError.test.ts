import { ARMError } from "Utils/arm/request";
import { logConsoleError } from "Utils/NotificationConsoleUtils";
import { reportError } from "./reportError";

jest.mock("Utils/NotificationConsoleUtils", () => ({ logConsoleError: jest.fn() }));

it("logs the message with every error property, such as the ARM code", () => {
  const error = new ARMError("The access token has expired.");
  error.code = "ExpiredAuthenticationToken";
  reportError("New copy job", error);
  const [logged] = jest.mocked(logConsoleError).mock.calls[0];
  expect(logged).toMatch(/^New copy job: The access token has expired\.\n/);
  expect(logged).toContain("ExpiredAuthenticationToken");
  expect(logged).toContain("stack");
});

it("logs non-object errors as text", () => {
  reportError("OneLake copy jobs", "offline");
  expect(logConsoleError).toHaveBeenLastCalledWith("OneLake copy jobs: offline");
});
