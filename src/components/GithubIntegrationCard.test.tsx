import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
    GitHubRepoListResult,
    GitHubSettings,
    GitHubSyncResult,
} from "../lib/data/GitHubDataAccess";
import { GitHubIntegrationError } from "../lib/data/GitHubDataAccess";
import { GITHUB_OAUTH_STATE_STORAGE_KEY } from "../lib/integrations/githubOAuthReturn";
import type { PMTask, Project } from "../state/types";
import { GithubIntegrationCard } from "./GithubIntegrationCard";

const connected: GitHubSettings = {
    githubUsername: "octocat",
    lastSyncedAt: null,
    updatedAt: "2026-08-31T10:00:00.000Z",
};

const projects: Project[] = [
    {
        id: "project-1", name: "Alpha", color: "#111111", workableStart: "09:00", workableEnd: "17:00",
        workableDays: [1, 2, 3, 4, 5], isArchived: false, sortOrder: 0,
        createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-01T00:00:00.000Z",
    },
    {
        id: "project-2", name: "Beta", color: "#222222", workableStart: "09:00", workableEnd: "17:00",
        workableDays: [1, 2, 3, 4, 5], isArchived: false, sortOrder: 1,
        createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-01T00:00:00.000Z",
    },
];

const repoList: GitHubRepoListResult = {
    repos: [
        {
            ownerId: "owner-1", fullName: "octocat/hello-world", selected: true, projectId: "project-1",
            labelFilter: "bug", includeClosed: false, isStale: false, isHidden: false, updatedAt: "2026-08-31T10:00:00.000Z",
        },
        {
            ownerId: "owner-1", fullName: "octocat/gone", selected: true, projectId: null,
            labelFilter: null, includeClosed: false, isStale: true, isHidden: false, updatedAt: "2026-08-31T10:00:00.000Z",
        },
    ],
    labels: { "octocat/hello-world": ["bug", "enhancement"], "octocat/gone": [] },
};

const syncResult: GitHubSyncResult = {
    issues: [{
        number: 7,
        title: "Fix sync",
        html_url: "https://github.com/octocat/hello-world/issues/7",
        state: "open",
        closed: false,
        labels: [{ name: "bug" }],
    }],
    repo: { fullName: "octocat/hello-world", projectId: "project-1", labelFilter: "bug", includeClosed: false },
    syncedAt: "2026-08-31T12:00:00.000Z",
};

const authorizationUrl = "https://github.com/login/oauth/authorize?client_id=client-id&redirect_uri=https%3A%2F%2Fworktime.test%2Fauth%2Fgithub%2Fcallback&scope=repo&state=state-123";

function fakeAccess(settings: GitHubSettings | null = connected) {
    return {
        beginAuthorization: vi.fn().mockResolvedValue(authorizationUrl),
        completeAuthorization: vi.fn(),
        loadSettings: vi.fn().mockResolvedValue(settings),
        listRepos: vi.fn().mockResolvedValue(repoList),
        toggleSelection: vi.fn().mockResolvedValue(undefined),
        updateRepoOptions: vi.fn().mockResolvedValue(undefined),
        removeRepo: vi.fn().mockResolvedValue(undefined),
        setHidden: vi.fn().mockResolvedValue(undefined),
        sync: vi.fn().mockResolvedValue(syncResult),
        disconnect: vi.fn().mockResolvedValue({ revoked: true }),
    };
}

function createdTask(title = "Created"): PMTask {
    return {
        id: "task-1", title, projectId: null, status: "Backlog", priority: "Medium",
        timeSpentMinutes: 0, tags: [], links: [], checklist: [], sortOrder: 0,
        isArchived: false, createdAt: "2026-08-31T12:00:00.000Z", updatedAt: "2026-08-31T12:00:00.000Z", relatedTo: [],
    };
}

function renderCard(access: ReturnType<typeof fakeAccess>, navigateTo = vi.fn()) {
    return render(<GithubIntegrationCard dataAccess={access} currentTasks={[]} projects={projects} createTask={vi.fn()} updateTask={vi.fn()} navigateTo={navigateTo} />);
}

describe("GithubIntegrationCard", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        sessionStorage.clear();
    });

    it("offers only synced repositories and scopes the issue list to the chosen one", async () => {
        const user = userEvent.setup();
        const access = fakeAccess();
        const secondRepo = "octocat/second";
        const secondIssue = { ...syncResult.issues[0], title: "Fix the second repo", html_url: `https://github.com/${secondRepo}/issues/7` };
        access.listRepos.mockResolvedValue({
            ...repoList,
            repos: [
                ...repoList.repos,
                { ...repoList.repos[0], fullName: secondRepo },
                { ...repoList.repos[0], fullName: "octocat/unsynced" },
            ],
        });
        access.sync.mockResolvedValueOnce(syncResult).mockResolvedValueOnce({
            ...syncResult, repo: { ...syncResult.repo, fullName: secondRepo }, issues: [secondIssue],
        });
        const task = createdTask("Manual task");
        const createTask = vi.fn();
        const updateTask = vi.fn();
        render(<GithubIntegrationCard dataAccess={access} currentTasks={[task]} projects={projects} createTask={createTask} updateTask={updateTask} />);

        for (const repo of [syncResult.repo.fullName, secondRepo]) {
            await user.click(await screen.findByRole("button", { name: `Sync ${repo}` }));
            const preview = await screen.findByRole("dialog", { name: "GitHub sync preview" });
            await user.click(within(preview).getByRole("button", { name: "Cancel" }));
        }
        await user.click(screen.getByRole("button", { name: "Attach existing issue" }));
        const picker = within(screen.getByRole("dialog", { name: "Attach existing issue" }));
        expect(picker.queryByRole("list", { name: "Available issues" })).not.toBeInTheDocument();
        expect(picker.getAllByRole("option").map((option) => option.textContent)).toEqual([
            "Choose a synced repository", syncResult.repo.fullName, secondRepo,
        ]);
        await user.selectOptions(picker.getByLabelText("Repository"), secondRepo);
        expect(picker.queryByRole("button", { name: /Fix sync/ })).not.toBeInTheDocument();
        await user.click(picker.getByRole("button", { name: /#7.*Fix the second repo/ }));
        await user.click(picker.getByRole("button", { name: /Manual task/ }));
        await user.click(picker.getByRole("button", { name: "Attach issue" }));

        expect(updateTask).toHaveBeenCalledExactlyOnceWith(task.id, { links: [secondIssue.html_url], tags: [secondRepo] });
        expect(createTask).not.toHaveBeenCalled();
        expect(access.sync).toHaveBeenCalledTimes(2);
    });

    it("starts the OAuth authorize redirect from the connect button", async () => {
        const user = userEvent.setup();
        const access = fakeAccess(null);
        const navigateTo = vi.fn();
        render(<GithubIntegrationCard dataAccess={access} currentTasks={[]} projects={projects} createTask={vi.fn()} updateTask={vi.fn()} navigateTo={navigateTo} />);

        await user.click(await screen.findByRole("button", { name: "Connect GitHub" }));

        await waitFor(() => expect(navigateTo).toHaveBeenCalledWith(authorizationUrl));
        expect(access.beginAuthorization).toHaveBeenCalledWith(expect.any(String));
        expect(access.beginAuthorization.mock.calls[0][0]).toMatch(/^web\.[0-9a-f]{32}$/);
        expect(sessionStorage.getItem(GITHUB_OAUTH_STATE_STORAGE_KEY)).toBe(access.beginAuthorization.mock.calls[0][0]);
    });

    it("clears pending OAuth state when authorization cannot start", async () => {
        const user = userEvent.setup();
        const access = fakeAccess(null);
        access.beginAuthorization.mockRejectedValue(new GitHubIntegrationError("GITHUB_NOT_CONFIGURED", "Not configured"));
        render(<GithubIntegrationCard dataAccess={access} currentTasks={[]} projects={projects} createTask={vi.fn()} updateTask={vi.fn()} navigateTo={vi.fn()} />);

        await user.click(await screen.findByRole("button", { name: "Connect GitHub" }));

        expect(await screen.findByRole("alert")).toBeInTheDocument();
        expect(sessionStorage.getItem(GITHUB_OAUTH_STATE_STORAGE_KEY)).toBeNull();
    });

    it("loads the connected username and repo rows with collapsed per-repo controls", async () => {
        const user = userEvent.setup();
        const access = fakeAccess();
        render(<GithubIntegrationCard dataAccess={access} currentTasks={[]} projects={projects} createTask={vi.fn()} updateTask={vi.fn()} />);

        expect(await screen.findByText("Connected")).toBeInTheDocument();
        expect(screen.getByText(/Signed in as/)).toHaveTextContent("octocat");
        expect(screen.getByText(/Last synced:/)).toHaveTextContent("Never");
        expect(screen.getByLabelText("Select octocat/hello-world")).toBeChecked();
        expect(screen.getByRole("button", { name: "Sync octocat/hello-world" })).toBeEnabled();
        expect(screen.getByRole("button", { name: "Sync selected (1)" })).toBeEnabled();
        expect(screen.queryByLabelText("Project for octocat/hello-world")).not.toBeInTheDocument();

        await user.click(screen.getByRole("button", { name: "Toggle options for octocat/hello-world" }));
        expect(screen.getByLabelText("Project for octocat/hello-world")).toHaveValue("project-1");
        const labelFilter = screen.getByLabelText("Label filter for octocat/hello-world");
        expect(labelFilter).toHaveValue("bug");
        expect(within(labelFilter).getByRole("option", { name: "No filter" })).toBeInTheDocument();
        expect(within(labelFilter).getByRole("option", { name: "enhancement" })).toBeInTheDocument();
        expect(screen.getByLabelText("Include closed issues from octocat/hello-world")).not.toBeChecked();
    });

    it("saves per-repo option and selection edits", async () => {
        const user = userEvent.setup();
        const access = fakeAccess();
        render(<GithubIntegrationCard dataAccess={access} currentTasks={[]} projects={projects} createTask={vi.fn()} updateTask={vi.fn()} />);

        await user.click(await screen.findByRole("button", { name: "Toggle options for octocat/hello-world" }));
        await user.selectOptions(screen.getByLabelText("Project for octocat/hello-world"), "project-2");
        await waitFor(() => expect(access.updateRepoOptions).toHaveBeenCalledWith("octocat/hello-world", {
            projectId: "project-2",
            labelFilter: "bug",
            includeClosed: false,
        }));

        await user.selectOptions(screen.getByLabelText("Label filter for octocat/hello-world"), "");
        await waitFor(() => expect(access.updateRepoOptions).toHaveBeenLastCalledWith("octocat/hello-world", {
            projectId: "project-2",
            labelFilter: null,
            includeClosed: false,
        }));

        await user.click(screen.getByLabelText("Include closed issues from octocat/hello-world"));
        await waitFor(() => expect(access.updateRepoOptions).toHaveBeenLastCalledWith("octocat/hello-world", {
            projectId: "project-2",
            labelFilter: null,
            includeClosed: true,
        }));

        await user.click(screen.getByLabelText("Select octocat/hello-world"));
        await waitFor(() => expect(access.toggleSelection).toHaveBeenCalledWith("octocat/hello-world", false));
    });

    it("previews without creating, then confirms through the PM callback", async () => {
        const user = userEvent.setup();
        const access = fakeAccess();
        const createTask = vi.fn().mockResolvedValue(createdTask("Fix sync"));
        render(<GithubIntegrationCard dataAccess={access} currentTasks={[]} projects={projects} createTask={createTask} updateTask={vi.fn()} />);

        await user.click(await screen.findByRole("button", { name: "Sync octocat/hello-world" }));
        const dialog = await screen.findByRole("dialog", { name: "GitHub sync preview" });
        expect(within(dialog).getByText("Fix sync")).toBeInTheDocument();
        expect(within(dialog).getByText("octocat/hello-world")).toBeInTheDocument();
        expect(within(dialog).getByLabelText("Project for Fix sync")).toHaveValue("project-1");
        expect(createTask).not.toHaveBeenCalled();
        await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
        expect(screen.queryByRole("dialog", { name: "GitHub sync preview" })).not.toBeInTheDocument();
        expect(createTask).not.toHaveBeenCalled();

        await user.click(screen.getByRole("button", { name: "Sync octocat/hello-world" }));
        await user.selectOptions(await screen.findByLabelText("Project for Fix sync"), "project-2");
        await user.click(await screen.findByRole("button", { name: "Create 1 task" }));
        await waitFor(() => expect(createTask).toHaveBeenCalledWith("Fix sync", expect.objectContaining({
            status: "Backlog",
            priority: "Medium",
            description: "",
            tags: ["octocat/hello-world"],
            links: ["https://github.com/octocat/hello-world/issues/7"],
            projectId: "project-2",
        })));
        expect(await screen.findByLabelText("GitHub sync result for octocat/hello-world")).toHaveTextContent("Created 1");
        expect(screen.getByText(/Last synced:/)).not.toHaveTextContent("Never");
    });

    it("removes selected tasks from the preview before creating", async () => {
        const user = userEvent.setup();
        const access = fakeAccess();
        access.sync.mockResolvedValue({
            ...syncResult,
            issues: [
                syncResult.issues[0],
                { ...syncResult.issues[0], number: 8, title: "Keep this issue", html_url: "https://github.com/octocat/hello-world/issues/8" },
            ],
        });
        const createTask = vi.fn().mockResolvedValue(createdTask());
        render(<GithubIntegrationCard dataAccess={access} currentTasks={[]} projects={projects} createTask={createTask} updateTask={vi.fn()} />);

        await user.click(await screen.findByRole("button", { name: "Sync octocat/hello-world" }));
        const dialog = await screen.findByRole("dialog", { name: "GitHub sync preview" });
        await user.click(within(dialog).getByRole("button", { name: "Remove Fix sync from import" }));

        expect(within(dialog).queryByText("Fix sync")).not.toBeInTheDocument();
        expect(within(dialog).getByText("Keep this issue")).toBeInTheDocument();
        await user.click(within(dialog).getByRole("button", { name: "Create 1 task" }));

        await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1));
        expect(createTask).toHaveBeenCalledWith("Keep this issue", expect.anything());
        expect(createTask).not.toHaveBeenCalledWith("Fix sync", expect.anything());
    });

    it("shows the empty state when a sync yields nothing new", async () => {
        const user = userEvent.setup();
        const access = fakeAccess();
        access.sync.mockResolvedValue({ ...syncResult, issues: [] });
        const createTask = vi.fn();
        render(<GithubIntegrationCard dataAccess={access} currentTasks={[]} projects={projects} createTask={createTask} updateTask={vi.fn()} />);

        await user.click(await screen.findByRole("button", { name: "Sync octocat/hello-world" }));
        const dialog = await screen.findByRole("dialog", { name: "GitHub sync preview" });
        expect(within(dialog).getByText(/No new tasks to create/)).toBeInTheDocument();
        expect(within(dialog).getByRole("button", { name: "Create 0 tasks" })).toBeDisabled();
        expect(createTask).not.toHaveBeenCalled();
    });

    it("shows the zero-repository empty state", async () => {
        const access = fakeAccess();
        access.listRepos.mockResolvedValue({ repos: [], labels: {} });
        render(<GithubIntegrationCard dataAccess={access} currentTasks={[]} projects={projects} createTask={vi.fn()} updateTask={vi.fn()} />);

        expect(await screen.findByText(/No repositories are tracked yet/)).toBeInTheDocument();
        expect(screen.queryByLabelText("Project for octocat/hello-world")).not.toBeInTheDocument();
    });

    it("reports a partial task-creation failure and keeps the preview open", async () => {
        const user = userEvent.setup();
        const access = fakeAccess();
        access.sync.mockResolvedValue({
            ...syncResult,
            issues: [
                syncResult.issues[0],
                { ...syncResult.issues[0], number: 8, title: "Second issue", html_url: "https://github.com/octocat/hello-world/issues/8" },
            ],
        });
        const createTask = vi.fn().mockResolvedValueOnce(createdTask()).mockRejectedValueOnce(new Error("write failed"));
        render(<GithubIntegrationCard dataAccess={access} currentTasks={[]} projects={projects} createTask={createTask} updateTask={vi.fn()} />);

        await user.click(await screen.findByRole("button", { name: "Sync octocat/hello-world" }));
        await user.click(await screen.findByRole("button", { name: "Create 2 tasks" }));

        expect(await screen.findByRole("alert")).toHaveTextContent("Created 1 task before task creation failed");
        expect(screen.getByRole("dialog", { name: "GitHub sync preview" })).toBeInTheDocument();
    });

    it("surfaces invalid-token recovery and rate-limit guidance", async () => {
        const user = userEvent.setup();
        const access = fakeAccess();
        const navigateTo = vi.fn();
        access.sync.mockRejectedValueOnce(new GitHubIntegrationError("GITHUB_TOKEN_INVALID", "invalid"));
        render(<GithubIntegrationCard dataAccess={access} currentTasks={[]} projects={projects} createTask={vi.fn()} updateTask={vi.fn()} navigateTo={navigateTo} />);

        await user.click(await screen.findByRole("button", { name: "Sync octocat/hello-world" }));
        expect(await screen.findByText("Needs reconnecting")).toBeInTheDocument();
        expect(screen.queryByText("Connected")).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Sync octocat/hello-world" })).not.toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "Reconnect" }));
        await waitFor(() => expect(navigateTo).toHaveBeenCalledWith(authorizationUrl));
    });

    it("keeps a healthy connection when a sync is rate limited", async () => {
        const user = userEvent.setup();
        const access = fakeAccess();
        access.sync.mockRejectedValueOnce(new GitHubIntegrationError("GITHUB_RATE_LIMITED", "limited", 12));
        renderCard(access);

        await user.click(await screen.findByRole("button", { name: "Sync octocat/hello-world" }));
        expect(await screen.findByRole("alert")).toHaveTextContent("Try again in 12 seconds");
        expect(screen.getByText("Connected")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Sync octocat/hello-world" })).toBeEnabled();
    });

    it("shows needs-reconnecting with a Reconnect control when the load-time check rejects the token", async () => {
        const user = userEvent.setup();
        const access = fakeAccess();
        access.listRepos.mockRejectedValue(new GitHubIntegrationError("GITHUB_TOKEN_INVALID", "invalid"));
        const navigateTo = vi.fn();
        renderCard(access, navigateTo);

        expect(await screen.findByText("Needs reconnecting")).toBeInTheDocument();
        expect(screen.queryByText("Connected")).not.toBeInTheDocument();
        expect(screen.getByText(/Last connected as/)).toHaveTextContent("octocat");
        expect(screen.queryByRole("button", { name: "Sync selected (0)" })).not.toBeInTheDocument();
        expect(screen.queryByLabelText("Select all repositories")).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Attach existing issue" })).not.toBeInTheDocument();
        expect(screen.queryByText(/No repositories are tracked yet/)).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Disconnect" })).toBeEnabled();

        await user.click(screen.getByRole("button", { name: "Reconnect" }));
        await waitFor(() => expect(navigateTo).toHaveBeenCalledWith(authorizationUrl));
        const state = access.beginAuthorization.mock.calls[0][0];
        expect(state).toMatch(/^web\.[0-9a-f]{32}$/);
        expect(sessionStorage.getItem(GITHUB_OAUTH_STATE_STORAGE_KEY)).toBe(state);
    });

    it("marks the connection unverified when GitHub cannot be reached, and retries", async () => {
        const user = userEvent.setup();
        const access = fakeAccess();
        access.listRepos.mockRejectedValueOnce(new GitHubIntegrationError("NETWORK_ERROR", "offline"));
        renderCard(access);

        expect(await screen.findByText("Unverified")).toBeInTheDocument();
        expect(screen.queryByText("Connected")).not.toBeInTheDocument();
        expect(screen.getByRole("alert")).toHaveTextContent("GitHub could not be reached");
        expect(screen.queryByRole("button", { name: "Reconnect" })).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Attach existing issue" })).not.toBeInTheDocument();

        await user.click(screen.getByRole("button", { name: "Retry" }));
        expect(await screen.findByText("Connected")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Sync octocat/hello-world" })).toBeEnabled();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("keeps stale repos editable but not syncable, and removable", async () => {
        const user = userEvent.setup();
        const access = fakeAccess();
        render(<GithubIntegrationCard dataAccess={access} currentTasks={[]} projects={projects} createTask={vi.fn()} updateTask={vi.fn()} />);

        expect(await screen.findByText("No longer accessible")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Sync octocat/gone" })).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Sync octocat/hello-world" })).toBeEnabled();
        expect(screen.queryByText(/no longer accessible on GitHub/)).not.toBeInTheDocument();

        await user.click(screen.getByRole("button", { name: "Toggle options for octocat/gone" }));
        expect(screen.getByText(/no longer accessible on GitHub/)).toBeInTheDocument();
        await user.selectOptions(screen.getByLabelText("Project for octocat/gone"), "project-2");
        await waitFor(() => expect(access.updateRepoOptions).toHaveBeenCalledWith("octocat/gone", {
            projectId: "project-2",
            labelFilter: null,
            includeClosed: false,
        }));

        await user.click(screen.getByRole("button", { name: "Remove octocat/gone" }));
        await waitFor(() => expect(access.removeRepo).toHaveBeenCalledWith("octocat/gone"));
        expect(screen.queryByLabelText("Project for octocat/gone")).not.toBeInTheDocument();
        expect(screen.queryByText("No longer accessible")).not.toBeInTheDocument();
    });

    it("selects and deselects all repositories at once", async () => {
        const user = userEvent.setup();
        const access = fakeAccess();
        render(<GithubIntegrationCard dataAccess={access} currentTasks={[]} projects={projects} createTask={vi.fn()} updateTask={vi.fn()} />);

        await screen.findByText("Connected");
        expect(screen.getByLabelText("Select all repositories")).toBeChecked();

        await user.click(screen.getByLabelText("Select all repositories"));
        await waitFor(() => expect(access.toggleSelection).toHaveBeenCalledWith("octocat/hello-world", false));
        expect(access.toggleSelection).toHaveBeenCalledWith("octocat/gone", false);
        expect(screen.getByLabelText("Select octocat/hello-world")).not.toBeChecked();
        expect(screen.getByText("0 of 2 selected")).toBeInTheDocument();

        await user.click(screen.getByLabelText("Select all repositories"));
        await waitFor(() => expect(access.toggleSelection).toHaveBeenCalledWith("octocat/hello-world", true));
        expect(access.toggleSelection).toHaveBeenCalledWith("octocat/gone", true);
        expect(screen.getByLabelText("Select octocat/hello-world")).toBeChecked();
        expect(screen.getByText("2 of 2 selected")).toBeInTheDocument();
    });

    it("syncs every selected repository in one action and merges the preview", async () => {
        const user = userEvent.setup();
        const access = fakeAccess();
        access.listRepos.mockResolvedValue({
            repos: [
                ...repoList.repos,
                {
                    ownerId: "owner-1", fullName: "octocat/second", selected: true, projectId: null,
                    labelFilter: null, includeClosed: false, isStale: false, isHidden: false, updatedAt: "2026-08-31T10:00:00.000Z",
                },
            ],
            labels: { ...repoList.labels, "octocat/second": [] },
        });
        access.sync.mockImplementation(async (fullName: string) => fullName === "octocat/hello-world"
            ? syncResult
            : {
                ...syncResult,
                issues: [{
                    ...syncResult.issues[0],
                    number: 9,
                    title: "Second repo issue",
                    html_url: "https://github.com/octocat/second/issues/9",
                }],
                repo: { fullName: "octocat/second", projectId: null, labelFilter: null, includeClosed: false },
            });
        const createTask = vi.fn().mockResolvedValue(createdTask());
        render(<GithubIntegrationCard dataAccess={access} currentTasks={[]} projects={projects} createTask={createTask} updateTask={vi.fn()} />);

        await user.click(await screen.findByRole("button", { name: "Sync selected (2)" }));

        const dialog = await screen.findByRole("dialog", { name: "GitHub sync preview" });
        expect(within(dialog).getByText(/From 2 repositories/)).toBeInTheDocument();
        expect(within(dialog).getByText("Fix sync")).toBeInTheDocument();
        expect(within(dialog).getByText("Second repo issue")).toBeInTheDocument();
        expect(access.sync).toHaveBeenCalledWith("octocat/hello-world", { isStale: false });
        expect(access.sync).toHaveBeenCalledWith("octocat/second", { isStale: false });
        expect(access.sync).not.toHaveBeenCalledWith("octocat/gone", expect.anything());

        await user.click(within(dialog).getByRole("button", { name: "Create 2 tasks" }));
        await waitFor(() => expect(createTask).toHaveBeenCalledTimes(2));
        expect(await screen.findByLabelText("GitHub sync result for octocat/hello-world")).toHaveTextContent("Created 1");
        expect(screen.getByLabelText("GitHub sync result for octocat/second")).toHaveTextContent("Created 1");
    });

    it("continues a bulk sync when one repository fails and reports it", async () => {
        const user = userEvent.setup();
        const access = fakeAccess();
        access.listRepos.mockResolvedValue({
            repos: [
                ...repoList.repos,
                {
                    ownerId: "owner-1", fullName: "octocat/second", selected: true, projectId: null,
                    labelFilter: null, includeClosed: false, isStale: false, isHidden: false, updatedAt: "2026-08-31T10:00:00.000Z",
                },
            ],
            labels: { ...repoList.labels, "octocat/second": [] },
        });
        access.sync.mockImplementation(async (fullName: string) => {
            if (fullName === "octocat/second") throw new GitHubIntegrationError("GITHUB_REPO_NOT_FOUND", "gone");
            return syncResult;
        });
        render(<GithubIntegrationCard dataAccess={access} currentTasks={[]} projects={projects} createTask={vi.fn()} updateTask={vi.fn()} />);

        await user.click(await screen.findByRole("button", { name: "Sync selected (2)" }));

        const dialog = await screen.findByRole("dialog", { name: "GitHub sync preview" });
        expect(within(dialog).getByText("Fix sync")).toBeInTheDocument();
        expect(within(dialog).getByRole("alert")).toHaveTextContent("Synced 1 of 2 repositories");
    });

    it("filters the repository list by search", async () => {
        const user = userEvent.setup();
        const access = fakeAccess();
        render(<GithubIntegrationCard dataAccess={access} currentTasks={[]} projects={projects} createTask={vi.fn()} updateTask={vi.fn()} />);

        await screen.findByText("Connected");
        await user.type(screen.getByLabelText("Search repositories"), "hello");
        expect(screen.getByLabelText("Select octocat/hello-world")).toBeInTheDocument();
        expect(screen.queryByLabelText("Select octocat/gone")).not.toBeInTheDocument();

        await user.clear(screen.getByLabelText("Search repositories"));
        await user.type(screen.getByLabelText("Search repositories"), "nomatch");
        expect(screen.getByText(/No repositories match/)).toBeInTheDocument();
        expect(screen.getByLabelText("Select all repositories")).toBeDisabled();
    });

    describe("hidden repositories", () => {
        const second = {
            ownerId: "owner-1", fullName: "octocat/second", selected: true, projectId: "project-2",
            labelFilter: null, includeClosed: true, isStale: false, isHidden: false, updatedAt: "2026-08-31T10:00:00.000Z",
        };

        function withRepos(access: ReturnType<typeof fakeAccess>, repos: GitHubRepoListResult["repos"]) {
            access.listRepos.mockResolvedValue({
                repos,
                labels: Object.fromEntries(repos.map((repo) => [repo.fullName, []])),
            });
        }

        it("hides a repository immediately and Undo restores it", async () => {
            const user = userEvent.setup();
            const access = fakeAccess();
            withRepos(access, [repoList.repos[0], second]);
            renderCard(access);

            await user.click(await screen.findByRole("button", { name: "Hide octocat/hello-world" }));
            expect(screen.queryByLabelText("Select octocat/hello-world")).not.toBeInTheDocument();
            expect(access.setHidden).toHaveBeenCalledWith("octocat/hello-world", true);
            expect(screen.getByText("Hidden repositories (1)")).toBeInTheDocument();
            expect(screen.getByLabelText("Show hidden repositories")).not.toBeChecked();

            await user.click(screen.getByRole("button", { name: "Undo" }));
            await waitFor(() => expect(access.setHidden).toHaveBeenLastCalledWith("octocat/hello-world", false));
            const list = screen.getByRole("list", { name: "GitHub repositories" });
            expect(within(list).getAllByRole("checkbox").map((box) => box.getAttribute("aria-label")))
                .toEqual(["Select octocat/hello-world", "Select octocat/second"]);
            expect(screen.queryByText(/Hidden repositories \(/)).not.toBeInTheDocument();
        });

        it("reveals hidden repositories without Sync and unhides them with preferences intact", async () => {
            const user = userEvent.setup();
            const access = fakeAccess();
            withRepos(access, [repoList.repos[0], { ...second, isHidden: true }]);
            renderCard(access);

            expect(await screen.findByText("Hidden repositories (1)")).toBeInTheDocument();
            expect(screen.queryByLabelText("Select octocat/second")).not.toBeInTheDocument();
            expect(screen.getByRole("button", { name: "Sync selected (1)" })).toBeEnabled();

            await user.click(screen.getByLabelText("Show hidden repositories"));
            const hidden = screen.getByRole("list", { name: "Hidden repositories" });
            expect(within(hidden).getByLabelText("Select octocat/second")).toBeChecked();
            expect(within(hidden).queryByRole("button", { name: "Sync octocat/second" })).not.toBeInTheDocument();
            expect(within(hidden).queryByRole("button", { name: "Hide octocat/second" })).not.toBeInTheDocument();
            await user.click(within(hidden).getByRole("button", { name: "Toggle options for octocat/second" }));
            expect(within(hidden).getByLabelText("Project for octocat/second")).toHaveValue("project-2");

            await user.click(within(hidden).getByRole("button", { name: "Unhide octocat/second" }));
            await waitFor(() => expect(access.setHidden).toHaveBeenCalledWith("octocat/second", false));
            const visible = screen.getByRole("list", { name: "GitHub repositories" });
            expect(within(visible).getByLabelText("Select octocat/second")).toBeChecked();
            expect(within(visible).getByLabelText("Project for octocat/second")).toHaveValue("project-2");
            expect(within(visible).getByLabelText("Include closed issues from octocat/second")).toBeChecked();
            expect(within(visible).getByRole("button", { name: "Sync octocat/second" })).toBeEnabled();
            expect(screen.getByRole("button", { name: "Sync selected (2)" })).toBeEnabled();
            expect(screen.queryByRole("list", { name: "Hidden repositories" })).not.toBeInTheDocument();
            expect(access.toggleSelection).not.toHaveBeenCalled();
            expect(access.updateRepoOptions).not.toHaveBeenCalled();
        });

        it("defaults the show-hidden toggle off on every load", async () => {
            const user = userEvent.setup();
            const access = fakeAccess();
            withRepos(access, [repoList.repos[0], { ...second, isHidden: true }]);
            const { unmount } = renderCard(access);
            await user.click(await screen.findByLabelText("Show hidden repositories"));
            expect(screen.getByRole("list", { name: "Hidden repositories" })).toBeInTheDocument();
            unmount();

            renderCard(access);
            expect(await screen.findByLabelText("Show hidden repositories")).not.toBeChecked();
            expect(screen.queryByRole("list", { name: "Hidden repositories" })).not.toBeInTheDocument();
        });

        it("excludes selected hidden repositories from bulk sync", async () => {
            const user = userEvent.setup();
            const access = fakeAccess();
            withRepos(access, [repoList.repos[0], { ...second, isHidden: true }]);
            renderCard(access);

            await user.click(await screen.findByRole("button", { name: "Sync selected (1)" }));
            await screen.findByRole("dialog", { name: "GitHub sync preview" });
            expect(access.sync).toHaveBeenCalledTimes(1);
            expect(access.sync).toHaveBeenCalledWith("octocat/hello-world", { isStale: false });
        });

        it("searches visible repositories only until hidden ones are shown", async () => {
            const user = userEvent.setup();
            const access = fakeAccess();
            withRepos(access, [repoList.repos[0], { ...second, isHidden: true }]);
            renderCard(access);

            await user.type(await screen.findByLabelText("Search repositories"), "second");
            expect(screen.getByText(/No repositories match/)).toBeInTheDocument();
            expect(screen.queryByLabelText("Select octocat/second")).not.toBeInTheDocument();

            await user.click(screen.getByLabelText("Show hidden repositories"));
            expect(within(screen.getByRole("list", { name: "Hidden repositories" })).getByLabelText("Select octocat/second")).toBeInTheDocument();
            expect(screen.queryByLabelText("Select octocat/hello-world")).not.toBeInTheDocument();

            await user.clear(screen.getByLabelText("Search repositories"));
            await user.type(screen.getByLabelText("Search repositories"), "hello");
            expect(screen.getByLabelText("Select octocat/hello-world")).toBeInTheDocument();
            expect(screen.queryByRole("list", { name: "Hidden repositories" })).not.toBeInTheDocument();
        });

        it("selects all visible repositories without touching hidden ones", async () => {
            const user = userEvent.setup();
            const access = fakeAccess();
            withRepos(access, [{ ...repoList.repos[0], selected: false }, { ...second, selected: false, isHidden: true }]);
            renderCard(access);

            await user.click(await screen.findByLabelText("Select all repositories"));
            await waitFor(() => expect(access.toggleSelection).toHaveBeenCalledWith("octocat/hello-world", true));
            expect(access.toggleSelection).toHaveBeenCalledTimes(1);
            expect(screen.getByText("1 of 1 selected")).toBeInTheDocument();

            await user.click(screen.getByLabelText("Show hidden repositories"));
            expect(screen.getByLabelText("Select octocat/second")).not.toBeChecked();
        });

        it("leaves hidden repositories out of the attach picker", async () => {
            const user = userEvent.setup();
            const access = fakeAccess();
            withRepos(access, [repoList.repos[0], second]);
            access.sync.mockImplementation(async (fullName: string) => ({
                ...syncResult,
                repo: { ...syncResult.repo, fullName },
                issues: [{ ...syncResult.issues[0], html_url: `https://github.com/${fullName}/issues/7` }],
            }));
            renderCard(access);

            await user.click(await screen.findByRole("button", { name: "Sync selected (2)" }));
            await user.click(within(await screen.findByRole("dialog", { name: "GitHub sync preview" })).getByRole("button", { name: "Cancel" }));
            await user.click(screen.getByRole("button", { name: "Hide octocat/second" }));
            await waitFor(() => expect(access.setHidden).toHaveBeenCalledWith("octocat/second", true));

            await user.click(screen.getByRole("button", { name: "Attach existing issue" }));
            const picker = within(screen.getByRole("dialog", { name: "Attach existing issue" }));
            expect(picker.getAllByRole("option").map((option) => option.textContent)).toEqual([
                "Choose a synced repository", "octocat/hello-world",
            ]);
        });

        it("shows a distinct state when every repository is hidden", async () => {
            const user = userEvent.setup();
            const access = fakeAccess();
            withRepos(access, repoList.repos.map((repo) => ({ ...repo, isHidden: true })));
            renderCard(access);

            expect(await screen.findByText(/All repositories are hidden/)).toBeInTheDocument();
            expect(screen.queryByText(/No repositories are tracked yet/)).not.toBeInTheDocument();
            expect(screen.queryByText(/No repositories match/)).not.toBeInTheDocument();
            expect(screen.getByRole("button", { name: "Sync selected (0)" })).toBeDisabled();

            await user.click(screen.getByLabelText("Show hidden repositories"));
            expect(screen.queryByText(/All repositories are hidden/)).not.toBeInTheDocument();
            expect(within(screen.getByRole("list", { name: "Hidden repositories" })).getAllByRole("listitem")).toHaveLength(2);
        });

        it("hides and unhides a stale repository with its stale treatment intact", async () => {
            const user = userEvent.setup();
            const access = fakeAccess();
            renderCard(access);

            await user.click(await screen.findByRole("button", { name: "Hide octocat/gone" }));
            expect(screen.queryByText("No longer accessible")).not.toBeInTheDocument();
            await user.click(screen.getByLabelText("Show hidden repositories"));
            const hidden = within(screen.getByRole("list", { name: "Hidden repositories" }));
            expect(hidden.getByText("No longer accessible")).toBeInTheDocument();
            expect(hidden.getByRole("button", { name: "Remove octocat/gone" })).toBeInTheDocument();

            await user.click(hidden.getByRole("button", { name: "Unhide octocat/gone" }));
            await waitFor(() => expect(access.setHidden).toHaveBeenLastCalledWith("octocat/gone", false));
            expect(screen.getByText("No longer accessible")).toBeInTheDocument();
            expect(screen.queryByRole("button", { name: "Sync octocat/gone" })).not.toBeInTheDocument();
        });

        it("restores the row and reports the error when hiding fails", async () => {
            const user = userEvent.setup();
            const access = fakeAccess();
            access.setHidden.mockRejectedValue(new GitHubIntegrationError("REPOSITORY_WRITE_FAILED", "Unable to save GitHub repository preferences."));
            renderCard(access);

            await user.click(await screen.findByRole("button", { name: "Hide octocat/hello-world" }));
            expect(await screen.findByRole("alert")).toHaveTextContent("Unable to save GitHub repository preferences.");
            expect(screen.getByLabelText("Select octocat/hello-world")).toBeInTheDocument();
            expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
        });
    });

    it("asks for confirmation and leaves the connection untouched when cancelled", async () => {
        const user = userEvent.setup();
        const access = fakeAccess();
        const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
        renderCard(access);

        await user.click(await screen.findByRole("button", { name: "Disconnect" }));
        expect(confirm).toHaveBeenCalledOnce();
        expect(access.disconnect).not.toHaveBeenCalled();
        expect(screen.getByText("Connected")).toBeInTheDocument();
    });

    it("disconnects after confirmation and stays disconnected on remount", async () => {
        const user = userEvent.setup();
        const access = fakeAccess();
        vi.spyOn(window, "confirm").mockReturnValue(true);
        const { unmount } = renderCard(access);

        await user.click(await screen.findByRole("button", { name: "Disconnect" }));
        await waitFor(() => expect(access.disconnect).toHaveBeenCalledOnce());
        expect(await screen.findByRole("button", { name: "Connect GitHub" })).toBeEnabled();
        expect(screen.queryByText("Connected")).not.toBeInTheDocument();
        expect(screen.queryByLabelText("Select octocat/hello-world")).not.toBeInTheDocument();
        expect(screen.queryByText(/couldn't revoke/)).not.toBeInTheDocument();

        unmount();
        access.loadSettings.mockResolvedValue(null);
        renderCard(access);
        expect(await screen.findByRole("button", { name: "Connect GitHub" })).toBeEnabled();
        expect(screen.queryByText("Connected")).not.toBeInTheDocument();
        expect(access.listRepos).toHaveBeenCalledOnce();
    });

    it("disconnects from the needs-reconnecting state", async () => {
        const user = userEvent.setup();
        const access = fakeAccess();
        access.listRepos.mockRejectedValue(new GitHubIntegrationError("GITHUB_TOKEN_INVALID", "invalid"));
        vi.spyOn(window, "confirm").mockReturnValue(true);
        renderCard(access);

        await screen.findByText("Needs reconnecting");
        await user.click(screen.getByRole("button", { name: "Disconnect" }));
        expect(await screen.findByRole("button", { name: "Connect GitHub" })).toBeEnabled();
        expect(screen.queryByText("Needs reconnecting")).not.toBeInTheDocument();
    });

    it("tells the user to revoke at GitHub when the revoke was not confirmed", async () => {
        const user = userEvent.setup();
        const access = fakeAccess();
        access.disconnect.mockResolvedValue({ revoked: false });
        vi.spyOn(window, "confirm").mockReturnValue(true);
        renderCard(access);

        await user.click(await screen.findByRole("button", { name: "Disconnect" }));
        expect(await screen.findByRole("status")).toHaveTextContent("GitHub → Settings → Applications");
        expect(screen.getByRole("button", { name: "Connect GitHub" })).toBeEnabled();
    });

    it.each([
        ["rejects", new GitHubIntegrationError("NETWORK_ERROR", "offline")],
        ["reports the row still present", new GitHubIntegrationError("SETTINGS_DELETE_FAILED", "GitHub is still connected. Try disconnecting again.")],
    ])("does not claim disconnection when the data access %s", async (_label, failure) => {
        const user = userEvent.setup();
        const access = fakeAccess();
        access.disconnect.mockRejectedValue(failure);
        vi.spyOn(window, "confirm").mockReturnValue(true);
        renderCard(access);

        await user.click(await screen.findByRole("button", { name: "Disconnect" }));
        expect(await screen.findByRole("alert")).toBeInTheDocument();
        expect(screen.getByText("Connected")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Connect GitHub" })).not.toBeInTheDocument();
        expect(screen.getByLabelText("Select octocat/hello-world")).toBeInTheDocument();
    });
});
