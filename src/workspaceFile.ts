import { bundlePointTables, hydratePointTablesInPlace } from "./pointTables";
import {
  createPma8tTemplate,
  migratePma8tTemplate,
  validateWorkspace,
} from "./types";
import type { Workspace } from "./types";
import pma8tTemplate from "./pma8t/template.json";

export type WorkspaceFile = {
  content: string;
  stamp: string;
};

export async function encodeWorkspaceSnapshot(
  workspace: Workspace,
): Promise<string> {
  const bundled = await bundlePointTables(workspace);
  return JSON.stringify(bundled);
}

export async function decodeWorkspaceSnapshot(
  raw: string,
): Promise<Workspace> {
  const parsed: unknown = JSON.parse(raw);
  validateWorkspace(parsed, { allowDraftTemplates: true });
  const hydrated = await hydratePointTablesInPlace(parsed);
  validateWorkspace(hydrated, { allowDraftTemplates: true });
  const workspace = hydrated as Workspace;
  workspace.projects = workspace.projects ?? [];
  workspace.templates = workspace.templates.map(migratePma8tTemplate);
  if (
    !workspace.templates.some((template) => template.id === pma8tTemplate.id) &&
    workspace.templates.length < 100
  )
    workspace.templates.push(createPma8tTemplate());
  return workspace;
}
