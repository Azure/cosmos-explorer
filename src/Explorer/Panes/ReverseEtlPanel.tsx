import { Button, Field, Input, MessageBar, MessageBarBody, Text } from "@fluentui/react-components";
import { stringifyError } from "Common/stringifyError";
import { ReverseEtlApiChecks } from "Explorer/Panes/ReverseEtlApiChecks";
import { CosmosFluentProvider } from "Explorer/Theme/ThemeUtil";
import { t } from "Localization/t";
import {
  clearTestToken,
  getTestTokenExpiry,
  isTestTokenAllowed,
  setTestToken,
  TokenResource,
} from "Utils/FabricWorkspaces";
import { useSidePanel } from "hooks/useSidePanel";
import React, { useState } from "react";

const tokenResources = (): { resource: TokenResource; label: string; audience: string }[] => [
  { resource: "fabric", label: t("reverseEtl.testTokenFabricLabel"), audience: "https://api.fabric.microsoft.com" },
  { resource: "storage", label: t("reverseEtl.testTokenStorageLabel"), audience: "https://storage.azure.com" },
];

const TestTokenField: React.FC<{ resource: TokenResource; label: string; audience: string }> = ({
  resource,
  label,
  audience,
}) => {
  const [input, setInput] = useState("");
  const [expiry, setExpiry] = useState<Date | undefined>(() => getTestTokenExpiry(resource));
  const [error, setError] = useState<string>();

  const apply = (): void => {
    try {
      setExpiry(setTestToken(resource, input));
      setError(undefined);
    } catch (tokenError) {
      setError(tokenError instanceof Error ? tokenError.message : stringifyError(tokenError));
    }
    setInput("");
  };

  if (expiry) {
    return (
      <MessageBar intent="warning" layout="multiline">
        <MessageBarBody>
          {t("reverseEtl.usingTestToken", { label, time: expiry.toLocaleTimeString() })}{" "}
          <Button
            size="small"
            appearance="transparent"
            onClick={() => {
              clearTestToken(resource);
              setExpiry(undefined);
            }}
          >
            {t("reverseEtl.clearTestToken")}
          </Button>
        </MessageBarBody>
      </MessageBar>
    );
  }

  return (
    <Field
      label={label}
      size="small"
      hint={t("reverseEtl.testTokenCommand", { resource: audience })}
      validationMessage={error}
    >
      <div style={{ display: "flex", gap: 8 }}>
        <Input
          type="password"
          size="small"
          autoComplete="off"
          style={{ flexGrow: 1 }}
          value={input}
          onChange={(_, data) => setInput(data.value)}
        />
        <Button size="small" disabled={!input.trim()} onClick={apply}>
          {t("reverseEtl.useTestToken")}
        </Button>
      </div>
    </Field>
  );
};

export interface ReverseEtlPanelProps {
  databaseId: string;
  containerId: string;
}

export const ReverseEtlPanel: React.FC<ReverseEtlPanelProps> = ({ databaseId, containerId }) => {
  const isOpen = useSidePanel((state) => state.isOpen);
  const closeSidePanel = useSidePanel((state) => state.closeSidePanel);

  return (
    <CosmosFluentProvider className="panelFormWrapper">
      <div className="panelMainContent">
        <p>{t("reverseEtl.source", { databaseId, containerId })}</p>
        <p>{t("reverseEtl.description")}</p>
        {isTestTokenAllowed() && (
          <section aria-label={t("reverseEtl.testTokenTitle")}>
            <Text weight="semibold" block>
              {t("reverseEtl.testTokenTitle")}
            </Text>
            <Text size={200} block>
              {t("reverseEtl.testTokenHint")}
            </Text>
            {tokenResources().map((item) => (
              <TestTokenField key={item.resource} {...item} />
            ))}
          </section>
        )}
        <ReverseEtlApiChecks isOpen={isOpen} databaseId={databaseId} containerId={containerId} />
      </div>
      <div className="panelFooter">
        <Button onClick={closeSidePanel}>{t("common.close")}</Button>
      </div>
    </CosmosFluentProvider>
  );
};
