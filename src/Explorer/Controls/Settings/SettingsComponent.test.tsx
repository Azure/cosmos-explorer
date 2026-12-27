import { IndexingPolicy } from "@azure/cosmos";
import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { FullTextPolicy } from "Contracts/DataModels";
import { ContainerPolicyComponentProps } from "./SettingsSubComponents/ContainerPolicyComponent";
import { logConsoleError } from "Utils/NotificationConsoleUtils";
import { ContainerIngestionMode, requestContainerIngestionMode } from "Utils/arm/containerIngestionMode";
import { AuthType } from "AuthType";
import { shallow } from "enzyme";
import { useIndexingPolicyStore } from "Explorer/Tabs/QueryTab/ResultsView";
import ko from "knockout";
import React from "react";
import { updateCollection } from "../../../Common/dataAccess/updateCollection";
import { updateOffer } from "../../../Common/dataAccess/updateOffer";
import * as DataModels from "../../../Contracts/DataModels";
import * as ViewModels from "../../../Contracts/ViewModels";
import { updateUserContext, userContext } from "../../../UserContext";
import Explorer from "../../Explorer";
import { CollectionSettingsTabV2 } from "../../Tabs/SettingsTabV2";
import { SettingsComponent, SettingsComponentProps, SettingsComponentState } from "./SettingsComponent";
import { TtlType, isDirty } from "./SettingsUtils";
import { collection } from "./TestUtils";
let mockRenderRealContainerPolicy = false;
jest.mock("Utils/arm/containerIngestionMode");
jest.mock("../../../Common/dataAccess/getIndexTransformationProgress", () => ({
  getIndexTransformationProgress: jest.fn().mockReturnValue(undefined),
}));
jest.mock("../../../Common/dataAccess/updateCollection", () => ({
  updateCollection: jest.fn().mockReturnValue({
    id: undefined,
    defaultTtl: undefined,
    indexingPolicy: undefined,
    conflictResolutionPolicy: undefined,
    changeFeedPolicy: undefined,
    analyticalStorageTtl: undefined,
    geospatialConfig: undefined,
    dataMaskingPolicy: {
      includedPaths: [],
      excludedPaths: ["/excludedPath"],
    },
    indexes: [],
  }),
}));
jest.mock("../../../Common/dataAccess/updateOffer", () => ({
  updateOffer: jest.fn().mockReturnValue({} as DataModels.Offer),
}));
jest.mock("Utils/NotificationConsoleUtils", () => ({
  ...jest.requireActual("Utils/NotificationConsoleUtils"),
  logConsoleError: jest.fn(),
}));
jest.mock("./SettingsSubComponents/ContainerPolicyComponent", () => ({
  ContainerPolicyComponent: (props: ContainerPolicyComponentProps) => {
    if (mockRenderRealContainerPolicy) {
      const { ContainerPolicyComponent: ActualContainerPolicyComponent } = jest.requireActual<
        typeof import("./SettingsSubComponents/ContainerPolicyComponent")
      >("./SettingsSubComponents/ContainerPolicyComponent");
      return <ActualContainerPolicyComponent {...props} />;
    }
    return (
      <div>
        <button onClick={() => props.onFullTextPolicyDirtyChange(true)}>Edit full-text</button>
        <button onClick={() => props.onFullTextPolicyDirtyChange(false)}>Revert full-text</button>
        <button onClick={() => props.onVectorEmbeddingPolicyDirtyChange(true)}>Edit vector</button>
        <button onClick={() => props.onVectorEmbeddingPolicyDirtyChange(false)}>Revert vector</button>
        <button onClick={() => props.onFullTextPolicyValidationChange(false)}>Invalid full-text</button>
        <button onClick={() => props.onFullTextPolicyValidationChange(true)}>Valid full-text</button>
      </div>
    );
  },
}));

describe("Container ingestion mode", () => {
  const request = jest.mocked(requestContainerIngestionMode);
  const inactive = { requestedState: "Disable", status: "Inactive" } as const;
  const active = {
    requestedState: "Enable",
    status: "Active",
    activePeriodExpiresAt: "2026-12-28T08:00:00Z",
  } as const;
  const previousAccount = userContext.databaseAccount;
  const setup = async (capability = true, sharedThroughput = false, initialMode: ContainerIngestionMode = inactive) => {
    jest.clearAllMocks();
    request.mockReset().mockResolvedValue(initialMode);
    updateUserContext({
      databaseAccount: {
        id: "account",
        name: "account",
        type: "Microsoft.DocumentDB/databaseAccounts",
        location: "westus",
        kind: "GlobalDocumentDB",
        properties: {
          capabilities: capability ? [{ name: "EnableContainerLevelIngestionMode", description: "" }] : [],
        },
      },
    });
    const settingsTab = new CollectionSettingsTabV2({
      collection: sharedThroughput
        ? {
            ...collection,
            offer: ko.observable<DataModels.Offer>(undefined),
            getDatabase: () => ({ isDatabaseShared: () => true }) as ViewModels.Database,
          }
        : collection,
      tabKind: ViewModels.CollectionTabKind.CollectionSettingsV2,
      title: "Scale & Settings",
      tabPath: "",
      node: undefined,
    });
    const ref = React.createRef<SettingsComponent>();
    await act(async () => {
      render(<SettingsComponent ref={ref} settingsTab={settingsTab} />);
    });
    fireEvent.click(screen.getByRole("tab", { name: "Settings", exact: true }));
    return ref.current!;
  };

  afterEach(() => {
    updateUserContext({ databaseAccount: previousAccount });
  });

  it.each([
    [false, false],
    [true, true],
  ])("hides the setting with capability %s and shared throughput %s", async (capability, sharedThroughput) => {
    await setup(capability, sharedThroughput);
    expect(screen.queryByRole("radiogroup", { name: "Ingestion Mode (preview)" })).not.toBeInTheDocument();
    expect(request).not.toHaveBeenCalled();
  });

  it("discards drafts and shows expiration only after ARM confirms activation", async () => {
    const settings = await setup();
    const group = screen.getByRole("radiogroup", { name: "Ingestion Mode (preview)" });
    const off = within(group).getByRole("radio", { name: "Off" });
    const on = within(group).getByRole("radio", { name: "On" });
    expect(off).toBeChecked();
    fireEvent.click(on);
    expect(on).toBeChecked();
    expect(settings.isSaveSettingsButtonEnabled()).toBe(true);
    expect(settings.isDiscardSettingsButtonEnabled()).toBe(true);
    expect(screen.queryByText(/Standard billing applies/)).not.toBeInTheDocument();
    expect(screen.getByText(/Save settings to enable Ingestion Mode/)).toBeVisible();
    act(() => settings.onRevertClick());
    expect(off).toBeChecked();
    expect(request).toHaveBeenCalledTimes(1);

    fireEvent.click(on);
    request.mockResolvedValueOnce(active);
    await act(async () => settings.onSaveClick());
    expect(request).toHaveBeenLastCalledWith("test", "test", "Enable");
    expect(updateCollection).not.toHaveBeenCalled();
    expect(screen.getByText(/Ingestion Mode is enabled.*December 28, 2026.*Standard billing applies/)).toBeVisible();
    expect(settings.isSaveSettingsButtonEnabled()).toBe(false);

    fireEvent.click(off);
    request.mockRejectedValueOnce(new Error("Not permitted"));
    await act(async () => settings.onSaveClick());
    expect(screen.getByText("Couldn't save the Ingestion Mode settings. Not permitted")).toBeVisible();
    expect(settings.isSaveSettingsButtonEnabled()).toBe(true);
    await act(async () => settings.onSaveClick());
    expect(request).toHaveBeenLastCalledWith("test", "test", "Disable");
    expect(off).toBeChecked();
    expect(screen.queryByText(/Standard billing applies/)).not.toBeInTheDocument();
  });

  it("shows active confirmation when ARM reports Active without an expiration", async () => {
    await setup(true, false, { requestedState: "Enable", status: "Active" });
    expect(await screen.findByText("Ingestion Mode is enabled for this container.")).toBeVisible();
  });
});

describe("Settings full-text save lifecycle", () => {
  const policy: FullTextPolicy = {
    package: "standard",
    defaultSpec: {
      language: "en-US",
      stopWordListKind: "basic",
      filters: ["stop"],
      addStopWords: ["cosmos"],
      futureField: "preserve",
    },
    fullTextPaths: [{ path: "/text" }],
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockRenderRealContainerPolicy = false;
    updateUserContext({ apiType: "SQL", features: { ...userContext.features, enableStopwordCustomization: true } });
  });

  afterEach(() => {
    mockRenderRealContainerPolicy = false;
  });

  const setup = async (persistedPolicy = policy) => {
    const fixture = {
      ...collection,
      rawDataModel: { ...collection.rawDataModel, id: "test", fullTextPolicy: persistedPolicy },
      id: ko.observable(collection.id()),
      defaultTtl: ko.observable(collection.defaultTtl()),
      analyticalStorageTtl: ko.observable(collection.analyticalStorageTtl()),
      conflictResolutionPolicy: ko.observable(collection.conflictResolutionPolicy()),
      changeFeedPolicy: ko.observable(collection.changeFeedPolicy()),
      geospatialConfig: ko.observable(collection.geospatialConfig()),
      computedProperties: ko.observable(collection.computedProperties()),
      vectorEmbeddingPolicy: ko.observable(collection.vectorEmbeddingPolicy()),
      dataMaskingPolicy: ko.observable(collection.dataMaskingPolicy()),
      fullTextPolicy: ko.observable(persistedPolicy),
      indexingPolicy: ko.observable({
        ...collection.indexingPolicy(),
        fullTextIndexes: [{ path: "/text" }],
      }),
    };
    const settingsTab = new CollectionSettingsTabV2({
      collection: fixture,
      tabKind: ViewModels.CollectionTabKind.CollectionSettingsV2,
      title: "Scale & Settings",
      tabPath: "",
      node: undefined,
    });
    const ref = React.createRef<SettingsComponent>();
    await act(async () => {
      render(<SettingsComponent ref={ref} settingsTab={settingsTab} />);
    });
    const settings = ref.current!;
    fireEvent.click(screen.getByRole("tab", { name: "Container Policies" }));
    return { settings, settingsTab, fixture };
  };

  it("keeps Save enabled when either policy remains dirty and disables it for invalid full-text", async () => {
    const { settings } = await setup();
    fireEvent.click(screen.getByRole("button", { name: "Edit full-text" }));
    fireEvent.click(screen.getByRole("button", { name: "Revert vector" }));
    expect(settings.isSaveSettingsButtonEnabled()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Edit vector" }));
    fireEvent.click(screen.getByRole("button", { name: "Revert full-text" }));
    expect(settings.isSaveSettingsButtonEnabled()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Invalid full-text" }));
    expect(settings.isSaveSettingsButtonEnabled()).toBe(false);
    await act(async () => settings.onSaveClick());
    expect(updateCollection).not.toHaveBeenCalled();
    expect(logConsoleError).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Valid full-text" }));
    expect(settings.isSaveSettingsButtonEnabled()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Revert vector" }));
    expect(settings.isSaveSettingsButtonEnabled()).toBe(false);
  });

  it("restores the complete baseline and clears dirty and invalid state on Discard", async () => {
    const { settings } = await setup();
    act(() =>
      settings.setState({
        fullTextPolicy: { ...policy, defaultSpec: { ...policy.defaultSpec, addStopWords: ["draft"] } },
        isFullTextPolicyDirty: true,
        isContainerPolicyDirty: true,
        isFullTextPolicyValid: false,
      }),
    );
    act(() => settings.onRevertClick());
    expect(settings.state.fullTextPolicy).toEqual(policy);
    expect(settings.state.isFullTextPolicyValid).toBe(true);
    expect(settings.isDiscardSettingsButtonEnabled()).toBe(false);
  });

  it("preserves policy on unrelated saves, prevents duplicate requests, and uses the service response as baseline", async () => {
    const { settings, fixture } = await setup();
    const response = { ...fixture.rawDataModel, fullTextPolicy: { ...policy, serverField: "returned" } };
    let resolveUpdate: (value: typeof response) => void;
    jest.mocked(updateCollection).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveUpdate = resolve;
      }),
    );
    act(() => settings.setState({ isSubSettingsSaveable: true }));
    let saving: Promise<void>;
    act(() => {
      saving = settings.onSaveClick();
    });
    await act(async () => settings.onSaveClick());
    expect(updateCollection).toHaveBeenCalledTimes(1);
    expect(updateCollection).toHaveBeenCalledWith(
      "test",
      "test",
      expect.objectContaining({
        fullTextPolicy: policy,
        indexingPolicy: expect.objectContaining({ fullTextIndexes: [{ path: "/text" }] }),
      }),
    );
    await act(async () => {
      resolveUpdate!(response);
      await saving;
    });
    expect(settings.state.fullTextPolicyBaseline).toEqual(response.fullTextPolicy);
    expect(settings.state.fullTextPolicy).toEqual(response.fullTextPolicy);
    expect(settings.isSaveSettingsButtonEnabled()).toBe(false);
  });

  it("keeps drafts and the original baseline after a service rejection", async () => {
    const { settings, settingsTab } = await setup();
    const draft = { ...policy, defaultSpec: { ...policy.defaultSpec, addStopWords: ["draft"] } };
    act(() => settings.setState({ fullTextPolicy: draft, isFullTextPolicyDirty: true, isContainerPolicyDirty: true }));
    jest.mocked(updateCollection).mockRejectedValueOnce(new Error("indexed analysis cannot change"));
    await act(async () => settings.onSaveClick());
    expect(settingsTab.isExecutionError()).toBe(true);
    expect(settings.state.fullTextPolicy).toEqual(draft);
    expect(settings.state.fullTextPolicyBaseline).toEqual(policy);
    expect(settings.isSaveSettingsButtonEnabled()).toBe(true);
  });

  it.each([false, true])(
    "preserves uneditable analysis while saving unrelated TTL changes with preview capability %s",
    async (preview) => {
      mockRenderRealContainerPolicy = true;
      updateUserContext({
        databaseAccount: {
          id: "account",
          name: "account",
          type: "Microsoft.DocumentDB/databaseAccounts",
          location: "westus",
          kind: "GlobalDocumentDB",
          properties: {
            capabilities: preview ? [{ name: "EnableNoSQLFullTextSearchPreviewFeatures", description: "" }] : [],
          },
        },
      });
      const persisted = { ...policy, defaultSpec: { ...policy.defaultSpec, stopWordListKind: "extended" } };
      const { settings, fixture } = await setup(persisted);
      act(() =>
        settings.setState({
          timeToLive: TtlType.On,
          timeToLiveSeconds: 3600,
          displayedTtlSeconds: "3600",
          isSubSettingsSaveable: true,
        }),
      );
      expect(settings.isSaveSettingsButtonEnabled()).toBe(true);
      jest.mocked(updateCollection).mockResolvedValueOnce({
        ...fixture.rawDataModel,
        defaultTtl: 3600,
        fullTextPolicy: persisted,
      });
      await act(async () => settings.onSaveClick());
      expect(updateCollection).toHaveBeenCalledWith(
        "test",
        "test",
        expect.objectContaining({ defaultTtl: 3600, fullTextPolicy: persisted }),
      );
      expect(settings.state.fullTextPolicy).toEqual(persisted);
    },
  );
});

describe("SettingsComponent", () => {
  const baseProps: SettingsComponentProps = {
    settingsTab: new CollectionSettingsTabV2({
      collection: collection,
      tabKind: ViewModels.CollectionTabKind.CollectionSettingsV2,
      title: "Scale & Settings",
      tabPath: "",
      node: undefined,
    }),
  };

  it("renders", () => {
    const wrapper = shallow(<SettingsComponent {...baseProps} />);
    expect(wrapper).toMatchSnapshot();
  });

  it("dirty value enables save button and discard button", () => {
    const wrapper = shallow(<SettingsComponent {...baseProps} />);
    const settingsComponentInstance = wrapper.instance() as SettingsComponent;
    expect(settingsComponentInstance.isSaveSettingsButtonEnabled()).toEqual(false);
    expect(settingsComponentInstance.isDiscardSettingsButtonEnabled()).toEqual(false);
    wrapper.setState({ isScaleSaveable: true, isScaleDiscardable: true });
    wrapper.update();
    expect(settingsComponentInstance.isSaveSettingsButtonEnabled()).toEqual(true);
    expect(settingsComponentInstance.isDiscardSettingsButtonEnabled()).toEqual(true);
    wrapper.setState({
      isScaleSaveable: false,
      isScaleDiscardable: false,
      isSubSettingsSaveable: true,
      isSubSettingsDiscardable: true,
    });
    wrapper.update();
    expect(settingsComponentInstance.isSaveSettingsButtonEnabled()).toEqual(true);
    expect(settingsComponentInstance.isDiscardSettingsButtonEnabled()).toEqual(true);
    wrapper.setState({ isSubSettingsSaveable: false, isSubSettingsDiscardable: false, isIndexingPolicyDirty: true });
    wrapper.update();
    expect(settingsComponentInstance.isSaveSettingsButtonEnabled()).toEqual(true);
    expect(settingsComponentInstance.isDiscardSettingsButtonEnabled()).toEqual(true);
    wrapper.setState({ isIndexingPolicyDirty: false, isConflictResolutionDirty: true });
    wrapper.update();
    expect(settingsComponentInstance.isSaveSettingsButtonEnabled()).toEqual(true);
    expect(settingsComponentInstance.isDiscardSettingsButtonEnabled()).toEqual(true);
  });

  it("auto pilot helper functions pass on correct value", () => {
    const newCollection = { ...collection };
    newCollection.offer = ko.observable<DataModels.Offer>({
      autoscaleMaxThroughput: 10000,
      manualThroughput: undefined,
      minimumThroughput: 400,
      id: "test",
      offerReplacePending: false,
    });

    const props = { ...baseProps };
    props.settingsTab.collection = newCollection;

    const wrapper = shallow(<SettingsComponent {...props} />);
    const settingsComponentInstance = wrapper.instance() as SettingsComponent;
    expect(settingsComponentInstance.hasProvisioningTypeChanged()).toEqual(false);
    wrapper.setState({
      isAutoPilotSelected: true,
      wasAutopilotOriginallySet: false,
      autoPilotThroughput: 1000,
    });
    wrapper.update();
    expect(settingsComponentInstance.hasProvisioningTypeChanged()).toEqual(true);
  });

  it("shouldShowKeyspaceSharedThroughputMessage", () => {
    let settingsComponentInstance = new SettingsComponent(baseProps);
    expect(settingsComponentInstance.shouldShowKeyspaceSharedThroughputMessage()).toEqual(false);

    const newContainer = new Explorer();
    updateUserContext({
      databaseAccount: {
        properties: {
          capabilities: [{ name: "EnableCassandra" }],
        },
      } as DataModels.DatabaseAccount,
    });

    const newCollection = { ...collection };
    newCollection.container = newContainer;
    const newDatabase = {
      nodeKind: undefined,
      rid: undefined,
      container: newContainer,
      self: undefined,
      id: undefined,
      collections: undefined,
      offer: undefined,
      isDatabaseExpanded: undefined,
      isDatabaseShared: ko.computed(() => true),
      selectedSubnodeKind: undefined,
      expandDatabase: undefined,
      collapseDatabase: undefined,
      loadCollections: undefined,
      findCollectionWithId: undefined,
      openAddCollection: undefined,
      readSettings: undefined,
      onSettingsClick: undefined,
      loadOffer: undefined,
    } as ViewModels.Database;
    newCollection.getDatabase = () => newDatabase;
    newCollection.offer = ko.observable(undefined);

    const props = { ...baseProps };
    props.settingsTab.collection = newCollection;

    settingsComponentInstance = new SettingsComponent(props);
    expect(settingsComponentInstance.shouldShowKeyspaceSharedThroughputMessage()).toEqual(true);
  });

  it("hasConflictResolution", () => {
    let settingsComponentInstance = new SettingsComponent(baseProps);
    expect(settingsComponentInstance.hasConflictResolution()).toEqual(undefined);

    const newContainer = new Explorer();
    updateUserContext({
      databaseAccount: {
        id: undefined,
        name: undefined,
        location: undefined,
        type: undefined,
        kind: undefined,
        properties: {
          documentEndpoint: undefined,
          tableEndpoint: undefined,
          gremlinEndpoint: undefined,
          cassandraEndpoint: undefined,
          enableMultipleWriteLocations: true,
        },
      },
    });
    const newCollection = { ...collection };
    newCollection.container = newContainer;
    newCollection.conflictResolutionPolicy = ko.observable({
      mode: DataModels.ConflictResolutionMode.Custom,
      conflictResolutionProcedure: undefined,
    } as DataModels.ConflictResolutionPolicy);

    const props = { ...baseProps };
    props.settingsTab.collection = newCollection;

    settingsComponentInstance = new SettingsComponent(props);
    expect(settingsComponentInstance.hasConflictResolution()).toEqual(true);
  });

  it("save calls updateCollection, updateMongoDBCollectionThroughRP and updateOffer", async () => {
    const wrapper = shallow(<SettingsComponent {...baseProps} />);
    wrapper.setState({ isSubSettingsSaveable: true, isScaleSaveable: true, isMongoIndexingPolicySaveable: true });
    wrapper.update();
    const settingsComponentInstance = wrapper.instance() as SettingsComponent;
    settingsComponentInstance.mongoDBCollectionResource = {
      id: "id",
    };
    await settingsComponentInstance.onSaveClick();
    expect(updateCollection).toHaveBeenCalled();
    expect(updateOffer).toHaveBeenCalled();
  });

  it("revert resets state values", async () => {
    const wrapper = shallow(<SettingsComponent {...baseProps} />);
    wrapper.setState({ timeToLive: TtlType.OnNoDefault, throughput: 10 });
    wrapper.update();
    let state = wrapper.state() as SettingsComponentState;
    expect(isDirty(state.timeToLive, state.timeToLiveBaseline)).toEqual(true);
    expect(isDirty(state.throughput, state.throughputBaseline)).toEqual(true);

    const settingsComponentInstance = wrapper.instance() as SettingsComponent;
    settingsComponentInstance.onRevertClick();
    state = wrapper.state() as SettingsComponentState;
    expect(isDirty(state.timeToLive, state.timeToLiveBaseline)).toEqual(false);
    expect(isDirty(state.throughput, state.throughputBaseline)).toEqual(false);
  });

  it("getAnalyticalStorageTtl", () => {
    const newCollection = { ...collection };
    newCollection.analyticalStorageTtl = ko.observable(10);
    const props = { ...baseProps };
    props.settingsTab.collection = newCollection;
    const wrapper = shallow(<SettingsComponent {...props} />);
    const settingsComponentInstance = wrapper.instance() as SettingsComponent;
    expect(settingsComponentInstance.getAnalyticalStorageTtl()).toEqual(10);
    wrapper.setState({ analyticalStorageTtlSelection: TtlType.Off });
    wrapper.update();
    expect(settingsComponentInstance.getAnalyticalStorageTtl()).toEqual(-1);
  });

  it("getUpdatedConflictResolutionPolicy", () => {
    const wrapper = shallow(<SettingsComponent {...baseProps} />);
    const conflictResolutionPolicyPath = "/_ts";
    const conflictResolutionPolicyProcedure = "sample_sproc";
    const expectSprocPath =
      "/dbs/" + collection.databaseId + "/colls/" + collection.id() + "/sprocs/" + conflictResolutionPolicyProcedure;

    wrapper.setState({
      conflictResolutionPolicyMode: DataModels.ConflictResolutionMode.LastWriterWins,
      conflictResolutionPolicyPath: conflictResolutionPolicyPath,
    });
    wrapper.update();
    const settingsComponentInstance = wrapper.instance() as SettingsComponent;
    let conflictResolutionPolicy = settingsComponentInstance.getUpdatedConflictResolutionPolicy();
    expect(conflictResolutionPolicy.mode).toEqual(DataModels.ConflictResolutionMode.LastWriterWins);
    expect(conflictResolutionPolicy.conflictResolutionPath).toEqual(conflictResolutionPolicyPath);

    wrapper.setState({
      conflictResolutionPolicyMode: DataModels.ConflictResolutionMode.Custom,
      conflictResolutionPolicyProcedure: conflictResolutionPolicyProcedure,
    });
    wrapper.update();
    conflictResolutionPolicy = settingsComponentInstance.getUpdatedConflictResolutionPolicy();
    expect(conflictResolutionPolicy.mode).toEqual(DataModels.ConflictResolutionMode.Custom);
    expect(conflictResolutionPolicy.conflictResolutionProcedure).toEqual(expectSprocPath);
  });

  it("should save throughput bucket changes when Save button is clicked", async () => {
    updateUserContext({
      apiType: "SQL",
      authType: AuthType.AAD,
    });

    const wrapper = shallow(<SettingsComponent {...baseProps} />);

    const settingsComponentInstance = wrapper.instance() as SettingsComponent;
    const isEnabled = settingsComponentInstance["throughputBucketsEnabled"];
    expect(isEnabled).toBe(true);

    wrapper.setState({
      isThroughputBucketsSaveable: true,
      throughputBuckets: [
        { id: 1, maxThroughputPercentage: 70 },
        { id: 2, maxThroughputPercentage: 60 },
      ],
    });

    await settingsComponentInstance.onSaveClick();

    expect(updateOffer).toHaveBeenCalledWith({
      databaseId: collection.databaseId,
      collectionId: collection.id(),
      currentOffer: expect.any(Object),
      autopilotThroughput: collection.offer().autoscaleMaxThroughput,
      manualThroughput: collection.offer().manualThroughput,
      throughputBuckets: [
        { id: 1, maxThroughputPercentage: 70 },
        { id: 2, maxThroughputPercentage: 60 },
      ],
    });

    expect(wrapper.state("isThroughputBucketsSaveable")).toBe(false);
  });

  it("should handle data masking policy updates correctly", async () => {
    updateUserContext({
      apiType: "SQL",
      authType: AuthType.AAD,
    });

    const wrapper = shallow(<SettingsComponent {...baseProps} />);
    const settingsComponentInstance = wrapper.instance() as SettingsComponent;

    wrapper.setState({
      dataMaskingContent: {
        includedPaths: [],
        excludedPaths: ["/excludedPath"],
      },
      dataMaskingContentBaseline: {
        includedPaths: [],
        excludedPaths: [],
      },
      isDataMaskingDirty: true,
    });

    await settingsComponentInstance.onSaveClick();

    // The test needs to match what onDataMaskingContentChange returns
    expect(updateCollection).toHaveBeenCalled();

    expect(wrapper.state("isDataMaskingDirty")).toBe(false);
    expect(wrapper.state("dataMaskingContentBaseline")).toEqual({
      includedPaths: [],
      excludedPaths: ["/excludedPath"],
    });
  });

  it("should validate data masking policy content", () => {
    const wrapper = shallow(<SettingsComponent {...baseProps} />);
    const settingsComponentInstance = wrapper.instance() as SettingsComponent;

    // Test with invalid data structure
    // Use invalid data type for testing validation
    type InvalidPolicy = Omit<DataModels.DataMaskingPolicy, "includedPaths"> & { includedPaths: string };
    const invalidPolicy: InvalidPolicy = {
      includedPaths: "invalid",
      excludedPaths: [],
    };
    // Use type assertion since we're deliberately testing with invalid data
    settingsComponentInstance["onDataMaskingContentChange"](invalidPolicy as unknown as DataModels.DataMaskingPolicy);

    // State should update with the content but also set validation errors
    expect(wrapper.state("dataMaskingContent")).toEqual({
      includedPaths: "invalid",
      excludedPaths: [],
    });
    expect(wrapper.state("dataMaskingValidationErrors")).toEqual(["includedPaths must be an array"]);

    // Test with valid data
    const validPolicy = {
      includedPaths: [
        {
          path: "/path1",
          strategy: "mask",
          startPosition: 0,
          length: 4,
        },
      ],
      excludedPaths: ["/excludedPath"],
    };

    settingsComponentInstance["onDataMaskingContentChange"](validPolicy);

    // State should update with valid data and no validation errors
    expect(wrapper.state("dataMaskingContent")).toEqual(validPolicy);
    expect(wrapper.state("dataMaskingValidationErrors")).toEqual([]);
  });

  it("should handle data masking discard correctly", () => {
    const wrapper = shallow(<SettingsComponent {...baseProps} />);
    const settingsComponentInstance = wrapper.instance() as SettingsComponent;

    const baselinePolicy = {
      includedPaths: [
        {
          path: "/basePath",
          strategy: "mask",
          startPosition: 0,
          length: 4,
        },
      ],
      excludedPaths: ["/excludedPath1"],
    };

    const modifiedPolicy = {
      includedPaths: [
        {
          path: "/newPath",
          strategy: "mask",
          startPosition: 1,
          length: 5,
        },
      ],
      excludedPaths: ["/excludedPath2"],
    };

    // Set initial state
    wrapper.setState({
      dataMaskingContent: modifiedPolicy,
      dataMaskingContentBaseline: baselinePolicy,
      isDataMaskingDirty: true,
    });

    // Call revert
    settingsComponentInstance.onRevertClick();

    // Verify state is reset
    expect(wrapper.state("dataMaskingContent")).toEqual(baselinePolicy);
    expect(wrapper.state("isDataMaskingDirty")).toBe(false);
    expect(wrapper.state("shouldDiscardDataMasking")).toBe(true);
  });

  it("should disable save button when data masking has validation errors", () => {
    const wrapper = shallow(<SettingsComponent {...baseProps} />);
    const settingsComponentInstance = wrapper.instance() as SettingsComponent;

    // Initially, save button should be disabled
    expect(settingsComponentInstance.isSaveSettingsButtonEnabled()).toBe(false);

    // Make data masking dirty with valid data
    wrapper.setState({
      isDataMaskingDirty: true,
      dataMaskingValidationErrors: [],
    });
    expect(settingsComponentInstance.isSaveSettingsButtonEnabled()).toBe(true);

    // Add validation errors - save should be disabled
    wrapper.setState({
      dataMaskingValidationErrors: ["includedPaths must be an array"],
    });
    expect(settingsComponentInstance.isSaveSettingsButtonEnabled()).toBe(false);

    // Clear validation errors - save should be enabled again
    wrapper.setState({
      dataMaskingValidationErrors: [],
    });
    expect(settingsComponentInstance.isSaveSettingsButtonEnabled()).toBe(true);
  });
});

describe("SettingsComponent - indexing policy subscription", () => {
  const baseProps: SettingsComponentProps = {
    settingsTab: new CollectionSettingsTabV2({
      collection: collection,
      tabKind: ViewModels.CollectionTabKind.CollectionSettingsV2,
      title: "Scale & Settings",
      tabPath: "",
      node: undefined,
    }),
  };

  it("subscribes to the correct container's indexing policy and updates state on change", async () => {
    const containerId = collection.id();
    const mockIndexingPolicy: IndexingPolicy = {
      automatic: false,
      indexingMode: "lazy",
      includedPaths: [{ path: "/foo/*" }],
      excludedPaths: [{ path: "/bar/*" }],
      compositeIndexes: [],
      spatialIndexes: [],
      vectorIndexes: [],
      fullTextIndexes: [],
    };

    const wrapper = shallow(<SettingsComponent {...baseProps} />);
    const instance = wrapper.instance() as SettingsComponent;

    await act(async () => {
      useIndexingPolicyStore.setState({
        indexingPolicies: {
          [containerId]: mockIndexingPolicy,
        },
      });
      // Wait for the async refreshCollectionData to complete
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    wrapper.update();

    expect(wrapper.state("indexingPolicyContent")).toEqual(mockIndexingPolicy);
    expect(wrapper.state("indexingPolicyContentBaseline")).toEqual(mockIndexingPolicy);
    // @ts-expect-error: rawDataModel is intentionally accessed for test validation
    expect(instance.collection.rawDataModel.indexingPolicy).toEqual(mockIndexingPolicy);
  });
});
