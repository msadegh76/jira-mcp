import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { Version2Client, AgileClient } from "jira.js";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import dotenv from "dotenv";

async function searchByJql(host: string, email: string, token: string, jql: string): Promise<any> {
  const auth = Buffer.from(`${email}:${token}`).toString("base64");
  const r = await fetch(`${host.replace(/\/$/, "")}/rest/api/3/search/jql`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Basic ${auth}` },
    body: JSON.stringify({ jql, fields: ["summary", "status", "priority", "assignee", "created"] }),
  });
  const data: any = await r.json();
  if (!r.ok) {
    throw new McpError(
      r.status >= 400 && r.status < 600 ? ErrorCode.InvalidRequest : ErrorCode.InternalError,
      data?.errorMessages?.join(", ") || data?.message || `JQL search failed (${r.status})`
    );
  }
  return data;
}

const JiraHostSchema = z.string().min(1).describe("Jira host domain (e.g., your-domain.atlassian.net)");
const JiraEmailSchema = z.string().email().describe("Jira account email");
const JiraApiTokenSchema = z.string().min(1).describe("Jira API token");
const IssueKeySchema = z.string().regex(/^[A-Z]+-\d+$/).describe("Jira issue key (e.g., PROJ-123)");
const ProjectKeySchema = z.string().min(1).max(10).regex(/^[A-Z][A-Z0-9]*$/).describe("Project key (e.g., PROJ)");
const JqlSchema = z.string().optional().describe("JQL query string");

const DeleteIssueSchema = z.object({
  issueKey: IssueKeySchema,
});

const GetIssuesSchema = z.object({
  projectKey: ProjectKeySchema.optional(),
  rapidView: z.union([z.number().int().positive(), z.string().regex(/^\d+$/)]).optional(),
  jql: JqlSchema,
});

const GetAssignedIssuesSchema = z.object({
  accountId: z.string().describe("User account ID"),
  status: z.enum(["current", "past", "all"]).default("current"),
  additionalJql: JqlSchema,
});

const UpdateIssueSchema = z.object({
  issueKey: IssueKeySchema,
  summary: z.string().optional(),
  description: z.string().optional(),
  assignee: z.string().optional(),
  status: z.string().optional(),
  priority: z.string().optional(),
}).refine(data => Object.keys(data).length > 1, {
  message: "Must provide issueKey and at least one field to update",
});

const CreateIssueSchema = z.object({
  projectKey: ProjectKeySchema,
  summary: z.string().min(1).max(255),
  issueType: z.string().min(1),
  description: z.string().optional(),
  assignee: z.string().optional(),
  labels: z.array(z.string()).optional(),
  components: z.array(z.string()).optional(),
  priority: z.string().optional(),
});

const CreateIssueLinkSchema = z.object({
  inwardIssueKey: IssueKeySchema,
  outwardIssueKey: IssueKeySchema,
  linkType: z.string().min(1),
});

const GetIssueSchema = z.object({
  issueKey: IssueKeySchema,
});

const GetUserSchema = z.object({
  email: JiraEmailSchema,
});

const ListFieldsSchema = z.object({});
const ListIssueTypesSchema = z.object({});
const ListLinkTypesSchema = z.object({});

const ListUsersSchema = z.object({
  startAt: z.number().int().min(0).optional().describe("The index of the first item to return (for pagination)."),
  maxResults: z.number().int().min(1).max(1000).optional().describe("The maximum number of items to return (page size)."),
});

const tools = [
  {
    name: "delete_issue",
    description: "Delete a Jira issue or subtask. This action is destructive and cannot be undone.",
    inputSchema: DeleteIssueSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "get_issues",
    description: "Get issues from a project or rapid board. Use projectKey for project-based queries, rapidView for board-based queries, or provide a complete jql string directly for cross-project queries.",
    inputSchema: GetIssuesSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_assigned_issues",
    description: "Get issues assigned to a user. Supports filtering by assignment status (current, past, or all historical assignments).",
    inputSchema: GetAssignedIssuesSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "update_issue",
    description: "Update an existing Jira issue. Supports updating summary, description, assignee, status (via transition), and priority.",
    inputSchema: UpdateIssueSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "create_issue",
    description: "Create a new Jira issue in a project. Requires project key, summary, and issue type.",
    inputSchema: CreateIssueSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "create_issue_link",
    description: "Create a link between two issues. Link types include 'Blocks', 'Is blocked by', 'Relates to', etc.",
    inputSchema: CreateIssueLinkSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "get_issue",
    description: "Get a specific Jira issue by its key. Returns full issue details including fields, status, and metadata.",
    inputSchema: GetIssueSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_user",
    description: "Find a user's account ID by their email address. Use this to resolve assignees before creating or updating issues.",
    inputSchema: GetUserSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "list_fields",
    description: "List all available fields in the Jira instance. Use this to discover custom fields and their exact names.",
    inputSchema: ListFieldsSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "list_issue_types",
    description: "List all available issue types (e.g., Bug, Task, Story, Epic). Use when creating issues to get valid type names.",
    inputSchema: ListIssueTypesSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "list_link_types",
    description: "List all available issue link types (e.g., Blocks, Relates to, Duplicate). Use when creating issue links.",
    inputSchema: ListLinkTypesSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "list_users",
    description: "List all Jira users (active, inactive, and previously deleted users with an Atlassian account). Supports pagination via startAt and maxResults.",
    inputSchema: ListUsersSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

const toolHandlers: Record<string, (args: any, jiraClient: Version2Client, agileClient: AgileClient, searchJql?: (jql: string) => Promise<any>) => Promise<any>> = {
  delete_issue: async (args, jira) => {
    await jira.issues.deleteIssue({ issueIdOrKey: args.issueKey });
    return { success: true, message: `Issue ${args.issueKey} deleted successfully.` };
  },

  get_issues: async (args, jira, agile, searchJql) => {
    let jql = "";
    if (args.rapidView) {
      const boardId = typeof args.rapidView === "string" ? parseInt(args.rapidView, 10) : args.rapidView;
      const config = await agile.board.getConfiguration({ boardId });
      if (!config.filter?.id) throw new McpError(ErrorCode.InvalidParams, `Board ${boardId} has no filter configured.`);
      const filter = await jira.filters.getFilter({ id: Number(config.filter.id) }) as { jql: string };
      jql = args.jql ? `${filter.jql} AND (${args.jql})` : filter.jql;
    } else if (args.projectKey) {
      jql = args.jql ? `project = "${args.projectKey}" AND (${args.jql})` : `project = "${args.projectKey}"`;
    } else if (args.jql) {
      jql = args.jql;
    } else {
      throw new McpError(ErrorCode.InvalidParams, "Either projectKey, rapidView, or jql must be provided.");
    }
    if (!searchJql) throw new McpError(ErrorCode.InternalError, "Search backend not configured.");
    return searchJql(jql);
  },

  get_assigned_issues: async (args, jira, _agile, searchJql) => {
    const { accountId, status, additionalJql } = args;
    let baseJql = status === "past" ? `assignee WAS "${accountId}"` :
                  status === "all" ? `(assignee = "${accountId}" OR assignee WAS "${accountId}")` :
                  `assignee = "${accountId}"`;
    const jql = additionalJql ? `${baseJql} AND (${additionalJql})` : baseJql;
    if (!searchJql) throw new McpError(ErrorCode.InternalError, "Search backend not configured.");
    return searchJql(jql);
  },

  update_issue: async (args, jira) => {
    const { issueKey, summary, description, assignee, status, priority } = args;
    const fields: any = {};
    if (summary) fields.summary = summary;
    if (description) fields.description = description;
    if (assignee !== undefined) fields.assignee = assignee === null ? null : { accountId: assignee };

    if (priority) {
      const priorities = await jira.issuePriorities.getPriorities();
      const found = priorities.find((p: any) => p.name?.toLowerCase() === priority.toLowerCase());
      if (found?.id) fields.priority = { id: found.id };
    }

    if (Object.keys(fields).length > 0) {
      await jira.issues.editIssue({ issueIdOrKey: issueKey, fields });
    }

    if (status) {
      const transitions = await jira.issues.getTransitions({ issueIdOrKey: issueKey });
      const target = transitions.transitions?.find((t: any) => t.to?.name?.toLowerCase() === status.toLowerCase());
      if (target?.id) {
        await jira.issues.doTransition({ issueIdOrKey: issueKey, transition: { id: target.id } });
      }
    }

    return jira.issues.getIssue({ issueIdOrKey: issueKey });
  },

  create_issue: async (args, jira) => {
    const { projectKey, summary, issueType, description, assignee, labels, components, priority } = args;
    const project = await jira.projects.getProject({ projectIdOrKey: projectKey });
    if (!project.id) throw new McpError(ErrorCode.InvalidParams, `Project "${projectKey}" not found.`);

    const issueTypes = await jira.issueTypes.getIssueAllTypes();
    const foundType = issueTypes.find((it: any) => it.name?.toLowerCase() === issueType.toLowerCase());
    if (!foundType?.id) throw new McpError(ErrorCode.InvalidParams, `Issue type "${issueType}" not found.`);

    const fields: any = { project: { id: project.id }, summary, issuetype: { id: foundType.id } };
    if (description) fields.description = description;
    if (assignee) fields.assignee = { accountId: assignee };
    if (labels) fields.labels = labels;

    if (priority) {
      const priorities = await jira.issuePriorities.getPriorities();
      const found = priorities.find((p: any) => p.name?.toLowerCase() === priority.toLowerCase());
      if (found?.id) fields.priority = { id: found.id };
    }

    if (components?.length && project.id) {
      const projectComponents = await jira.projectComponents.getProjectComponents({ projectIdOrKey: project.id });
      const compObjects = components.map((name: string) => {
        const found = projectComponents.find((c: any) => c.name?.toLowerCase() === name.toLowerCase());
        return found ? { id: found.id } : null;
      }).filter(Boolean);
      if (compObjects.length > 0) fields.components = compObjects;
    }

    return jira.issues.createIssue({ fields });
  },

  create_issue_link: async (args, jira) => {
    await jira.issueLinks.linkIssues({
      type: { name: args.linkType },
      inwardIssue: { key: args.inwardIssueKey },
      outwardIssue: { key: args.outwardIssueKey },
    });
    return { success: true, message: `Link '${args.linkType}' created between ${args.inwardIssueKey} and ${args.outwardIssueKey}.` };
  },

  get_issue: async (args, jira) => jira.issues.getIssue({ issueIdOrKey: args.issueKey }),

  get_user: async (args, jira) => {
    const users = await jira.userSearch.findUsers({ query: args.email, maxResults: 1 }) as any[];
    const found = users.find((u: any) => u.emailAddress?.toLowerCase() === args.email.toLowerCase());
    if (!found) throw new McpError(ErrorCode.InvalidRequest, `User with email "${args.email}" not found.`);
    return found;
  },

  list_fields: async (args, jira) => jira.issueFields.getFields(),
  list_issue_types: async (args, jira) => jira.issueTypes.getIssueAllTypes(),
  list_link_types: async (args, jira) => jira.issueLinkTypes.getIssueLinkTypes(),

  list_users: async (args, jira) => {
    const { startAt = 0, maxResults = 50 } = args;
    return jira.users.getAllUsers({ startAt, maxResults });
  },
};

export async function start() {
  dotenv.config();

  const JIRA_HOST = process.env.JIRA_HOST;
  const JIRA_EMAIL = process.env.JIRA_EMAIL;
  const JIRA_API_TOKEN = process.env.JIRA_API_TOKEN;

  if (!JIRA_HOST || !JIRA_EMAIL || !JIRA_API_TOKEN) {
    throw new Error("JIRA_HOST, JIRA_EMAIL, and JIRA_API_TOKEN environment variables are required.");
  }

  const jiraClient = new Version2Client({
    host: JIRA_HOST,
    authentication: { basic: { email: JIRA_EMAIL, apiToken: JIRA_API_TOKEN } },
  });

  const agileClient = new AgileClient({
    host: JIRA_HOST,
    authentication: { basic: { email: JIRA_EMAIL, apiToken: JIRA_API_TOKEN } },
  });

  const server = new Server(
    { name: "jira-mcp", version: "0.1.0" },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map(({ name, description, inputSchema, annotations }) => ({
      name,
      description,
      inputSchema: zodToJsonSchema(inputSchema, { $refStrategy: "none" }),
      annotations,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const tool = tools.find((t) => t.name === name);
    if (!tool) throw new McpError(ErrorCode.MethodNotFound, `Tool "${name}" not found.`);

    try {
      const parsed = tool.inputSchema.parse(args);
      const handler = toolHandlers[name];
      if (!handler) throw new McpError(ErrorCode.MethodNotFound, `Handler for "${name}" not implemented.`);
      const searchJql = (jql: string) => searchByJql(JIRA_HOST, JIRA_EMAIL, JIRA_API_TOKEN, jql);
      const result = await handler(parsed, jiraClient, agileClient, searchJql);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    } catch (error) {
      if (error instanceof z.ZodError) {
        throw new McpError(ErrorCode.InvalidParams, `Invalid arguments: ${error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", ")}`);
      }
      const err = error as any;
      const statusCode = err.status || 500;
      const message = err.errorMessages?.join(", ") || err.message || "Unknown error";
      throw new McpError(statusCode >= 400 && statusCode < 600 ? ErrorCode.InvalidRequest : ErrorCode.InternalError, message);
    }
  });

  server.onerror = (error) => console.error("[MCP Error]", error);
  process.on("SIGINT", async () => { await server.close(); process.exit(0); });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Jira MCP server running on stdio.");
}
