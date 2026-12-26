import { cloneProject } from "./project";
import type { Project } from "./types";

export class History {
  private past: string[] = [];
  private future: string[] = [];

  snapshot(project: Project): void {
    this.past.push(JSON.stringify(project));
    if (this.past.length > 80) this.past.shift();
    this.future = [];
  }

  undo(current: Project): Project | null {
    const prev = this.past.pop();
    if (!prev) return null;
    this.future.push(JSON.stringify(current));
    return JSON.parse(prev) as Project;
  }

  redo(current: Project): Project | null {
    const next = this.future.pop();
    if (!next) return null;
    this.past.push(JSON.stringify(current));
    return JSON.parse(next) as Project;
  }

  clear(): void {
    this.past = [];
    this.future = [];
  }
}

export function remember(history: History, project: Project): Project {
  history.snapshot(project);
  return cloneProject(project);
}
