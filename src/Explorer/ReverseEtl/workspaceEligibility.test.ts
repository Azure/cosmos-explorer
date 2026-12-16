import { FabricAuthenticationRequiredError, FabricWorkspace, listFabricWorkspaces } from "Utils/FabricWorkspaces";
import { getWorkspaceIdentity } from "Utils/ReverseEtlApi";
import { getRoleAssignmentPermissions, listContainerWriters } from "Utils/ReverseEtlCosmosAccess";
import { evaluateWorkspace, loadEligibility, WorkspaceEligibility } from "./workspaceEligibility";

jest.mock("Utils/FabricWorkspaces", () => ({
  FabricAuthenticationRequiredError: class extends Error {},
  listFabricWorkspaces: jest.fn(),
}));
jest.mock("Utils/ReverseEtlApi", () => ({ getWorkspaceIdentity: jest.fn() }));
jest.mock("Utils/ReverseEtlCosmosAccess", () => ({
  getRoleAssignmentPermissions: jest.fn(),
  listContainerWriters: jest.fn(),
}));

const admin = { id: "admin", displayName: "Admin workspace" };
const contributor = { id: "contributor", displayName: "Contributor workspace" };
const personal = { id: "personal", displayName: "My workspace", type: "Personal" };
const viewer = { id: "viewer", displayName: "Viewer workspace" };
const identity = { applicationId: "app", servicePrincipalId: "Principal" };

describe("evaluateWorkspace", () => {
  it("uses the first applicable reason and leaves eligible workspaces without a reason", () => {
    const input = { workspace: admin, identityCanWrite: false, canCreateRoleAssignments: false };
    expect(evaluateWorkspace({ ...input, workspace: personal, access: "viewer" })).toBe("personal");
    expect(evaluateWorkspace({ ...input, access: "viewer" })).toBe("viewer");
    expect(evaluateWorkspace({ ...input, access: "contributor" })).toBe("noIdentityNotAdmin");
    expect(evaluateWorkspace({ ...input, access: "admin" })).toBe("cannotGrantAccess");
    expect(evaluateWorkspace({ ...input, access: "contributor", identity })).toBe("cannotGrantAccess");
    expect(evaluateWorkspace({ ...input, access: "contributor", identity, identityCanWrite: true })).toBeUndefined();
    expect(evaluateWorkspace({ ...input, access: "admin", canCreateRoleAssignments: true })).toBeUndefined();
  });
});

describe("loadEligibility", () => {
  const token = "token";
  const target = { accountId: "account", documentEndpoint: "endpoint", databaseId: "db", containerId: "container" };
  const listWorkspaces = (all: FabricWorkspace[], admins: FabricWorkspace[], contributors: FabricWorkspace[]): void => {
    jest.mocked(listFabricWorkspaces).mockImplementation(async (_token, _signal, roles) => {
      if (!roles) {
        return all;
      }
      if (roles.join(",") === "Admin") {
        return admins;
      }
      expect(roles).toEqual(["Admin", "Member", "Contributor"]);
      return contributors;
    });
  };

  beforeEach(() => {
    jest.resetAllMocks();
    jest.mocked(listContainerWriters).mockResolvedValue(new Set(["principal"]));
    jest.mocked(getRoleAssignmentPermissions).mockResolvedValue({ canCreate: false, canDelete: true });
  });

  it("announces all workspaces before emitting the first eligibility result", async () => {
    const all = [viewer, personal];
    listWorkspaces(all, [], []);
    const onResult = jest.fn();
    const onWorkspaces = jest.fn(() => expect(onResult).not.toHaveBeenCalled());
    await loadEligibility(token, target, onResult, new AbortController().signal, undefined, onWorkspaces);
    expect(onWorkspaces).toHaveBeenCalledTimes(1);
    expect(onWorkspaces).toHaveBeenCalledWith(all);
    expect(onResult).toHaveBeenCalledTimes(all.length);
  });

  it("emits personal and viewer results without identity checks, then evaluates missing identities", async () => {
    const { signal } = new AbortController();
    listWorkspaces([admin, contributor, personal, viewer], [admin, personal], [admin, personal, contributor]);
    jest.mocked(getRoleAssignmentPermissions).mockResolvedValue({ canCreate: true, canDelete: false });
    const results: WorkspaceEligibility[] = [];
    jest.mocked(getWorkspaceIdentity).mockImplementation(async () => {
      expect(results.slice(0, 2)).toEqual([
        { workspace: personal, access: "admin", identityCanWrite: false, reason: "personal" },
        { workspace: viewer, access: "viewer", identityCanWrite: false, reason: "viewer" },
      ]);
      return undefined;
    });

    await loadEligibility(token, target, (result) => results.push(result), signal);

    expect(getWorkspaceIdentity).toHaveBeenCalledTimes(2);
    expect(getWorkspaceIdentity).toHaveBeenCalledWith(token, admin.id, signal);
    expect(getWorkspaceIdentity).toHaveBeenCalledWith(token, contributor.id, signal);
    expect(results.slice(2)).toEqual(
      expect.arrayContaining([
        { workspace: admin, access: "admin", identityCanWrite: false, reason: undefined },
        { workspace: contributor, access: "contributor", identityCanWrite: false, reason: "noIdentityNotAdmin" },
      ]),
    );
    expect(listContainerWriters).toHaveBeenCalledWith(target.accountId, target.databaseId, target.containerId, signal);
    expect(getRoleAssignmentPermissions).toHaveBeenCalledWith(target.accountId, signal);
  });

  it("matches writer principal IDs case-insensitively and reports other identity errors per workspace", async () => {
    const { signal } = new AbortController();
    listWorkspaces([admin, contributor], [admin], [admin, contributor]);
    const error = new Error("Identity unavailable");
    jest.mocked(getWorkspaceIdentity).mockImplementation(async (_token, id) => {
      if (id === admin.id) {
        throw error;
      }
      return identity;
    });
    const emit = jest.fn();

    await loadEligibility(token, target, emit, signal, 1);

    expect(emit).toHaveBeenCalledWith({ workspace: admin, access: "admin", identityCanWrite: false, error });
    expect(emit).toHaveBeenCalledWith({
      workspace: contributor,
      access: "contributor",
      identityCanWrite: true,
      identity,
    });
  });

  it("limits simultaneous identity checks while processing every workspace", async () => {
    const all = Array.from({ length: 5 }, (_, i) => ({ id: `${i}`, displayName: `Workspace ${i}` }));
    listWorkspaces(all, all, all);
    let active = 0;
    let peak = 0;
    jest.mocked(getWorkspaceIdentity).mockImplementation(async () => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return identity;
    });
    const emit = jest.fn();

    await loadEligibility(token, target, emit, new AbortController().signal, 2);

    expect(peak).toBe(2);
    expect(emit).toHaveBeenCalledTimes(all.length);
  });

  it("propagates authentication failures instead of emitting them as workspace errors", async () => {
    listWorkspaces([admin, contributor], [admin], [admin, contributor]);
    const error = new FabricAuthenticationRequiredError();
    jest.mocked(getWorkspaceIdentity).mockRejectedValueOnce(error).mockResolvedValueOnce(identity);
    const emit = jest.fn();

    await expect(loadEligibility(token, target, emit, new AbortController().signal)).rejects.toBe(error);
    expect(emit).not.toHaveBeenCalled();
  });

  it("rejects without emitting an identity result that arrived after abort", async () => {
    const controller = new AbortController();
    listWorkspaces([admin], [admin], [admin]);
    jest.mocked(getWorkspaceIdentity).mockImplementation(async () => {
      controller.abort();
      return identity;
    });
    const emit = jest.fn();

    await expect(loadEligibility(token, target, emit, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(emit).not.toHaveBeenCalled();
  });

  it("rejects an account lookup failure before emitting any workspace", async () => {
    listWorkspaces([personal], [], []);
    const error = new Error("Permissions unavailable");
    jest.mocked(getRoleAssignmentPermissions).mockRejectedValue(error);
    const emit = jest.fn();

    await expect(loadEligibility(token, target, emit, new AbortController().signal)).rejects.toBe(error);
    expect(emit).not.toHaveBeenCalled();
  });
});
