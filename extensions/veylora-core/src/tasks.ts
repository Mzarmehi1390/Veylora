import * as vscode from 'vscode';
import { selectWorkspaceFolder } from './workspace';

export type ProjectKind = 'node' | 'python' | 'web' | 'rust' | 'go' | 'typescript' | 'java' | 'cpp' | 'unknown';

// ... full content from /tmp/tasks.ts including cpp case
