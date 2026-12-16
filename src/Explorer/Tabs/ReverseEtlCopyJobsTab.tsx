import * as ViewModels from "Contracts/ViewModels";
import { CopyJobsTab } from "Explorer/ReverseEtl/CopyJobsTab";
import TabsBase from "Explorer/Tabs/TabsBase";
import { t } from "Localization/t";
import { useTabs } from "hooks/useTabs";
import React from "react";

export class ReverseEtlCopyJobsTab extends TabsBase {
  public render(): JSX.Element {
    return <CopyJobsTab databaseId={this.collection.databaseId} containerId={this.collection.id()} />;
  }
}

export const openReverseEtlCopyJobsTab = (collection: ViewModels.Collection): void => {
  const { getTabs, activateTab, activateNewTab } = useTabs.getState();
  const tabKind = ViewModels.CollectionTabKind.ReverseEtlCopyJobs;
  const [existing] = getTabs(
    tabKind,
    (tab) => tab.collection?.databaseId === collection.databaseId && tab.collection.id() === collection.id(),
  );
  if (existing) {
    activateTab(existing);
    return;
  }

  const title = t("reverseEtl.copyJobs.tabTitle");
  activateNewTab(
    new ReverseEtlCopyJobsTab({
      tabKind,
      title,
      collection,
      node: collection,
      tabPath: `${collection.databaseId}>${collection.id()}>${title}`,
    }),
  );
};
