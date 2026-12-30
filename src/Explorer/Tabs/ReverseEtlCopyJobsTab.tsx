import { ActionType, OpenCollectionTab, TabKind } from "Contracts/ActionContracts";
import * as ViewModels from "Contracts/ViewModels";
import { CommandButtonComponentProps } from "Explorer/Controls/CommandButton/CommandButtonComponent";
import { CopyJobsTab } from "Explorer/ReverseEtl/CopyJobsTab";
import TabsBase from "Explorer/Tabs/TabsBase";
import { t } from "Localization/t";
import { useTabs } from "hooks/useTabs";
import React from "react";

interface ReverseEtlCopyJobsTabOptions extends ViewModels.TabOptions {
  autoOpenDraft?: boolean;
  openNewJobOnMount?: boolean;
}

export class ReverseEtlCopyJobsTab extends TabsBase {
  private commandBarButtons: CommandButtonComponentProps[] = [];
  private readonly autoOpenDraft: boolean;
  private readonly openNewJobOnMount: boolean;
  protected persistedState: OpenCollectionTab;

  constructor(options: ReverseEtlCopyJobsTabOptions) {
    super(options);
    this.autoOpenDraft = options.autoOpenDraft ?? true;
    this.openNewJobOnMount = options.openNewJobOnMount ?? false;
    this.persistedState = {
      actionType: ActionType.OpenCollectionTab,
      tabKind: TabKind.ReverseEtlCopyJobs,
      databaseResourceId: options.collection.databaseId,
      collectionResourceId: options.collection.id(),
    };
  }

  public render(): JSX.Element {
    return (
      <CopyJobsTab
        databaseId={this.collection.databaseId}
        containerId={this.collection.id()}
        autoOpenDraft={this.autoOpenDraft}
        openNewJobOnMount={this.openNewJobOnMount}
        onCommandBarButtonsChange={this.setCommandBarButtons}
      />
    );
  }

  protected getTabsButtons(): CommandButtonComponentProps[] {
    return this.commandBarButtons;
  }

  private setCommandBarButtons = (buttons: CommandButtonComponentProps[]): void => {
    this.commandBarButtons = buttons;
    this.updateNavbarWithTabsButtons();
  };
}

export const openReverseEtlCopyJobsTab = (
  collection: ViewModels.Collection,
  options?: Pick<ReverseEtlCopyJobsTabOptions, "autoOpenDraft" | "openNewJobOnMount">,
): void => {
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
      ...options,
    }),
  );
};
