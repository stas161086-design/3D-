import { normalizeEngineSettings } from "./settings";
import { graphKey } from "./mixPlan";
import { History } from "../shared/history";
import { cloneProject } from "../shared/project";
import type { EngineSettings, Project } from "../shared/types";

export class StudioCore {
  project: Project;
  readonly history = new History();

  constructor(project: Project) {
    this.project = project;
    this.project.engine = normalizeEngineSettings(project.engine);
  }

  load(project: Project): void {
    this.project = project;
    this.project.engine = normalizeEngineSettings(project.engine);
  }

  commit(mutator: () => void): void {
    this.history.snapshot(this.project);
    mutator();
    this.project.engine = normalizeEngineSettings(this.project.engine);
  }

  undo(): Project | null {
    const prev = this.history.undo(this.project);
    if (!prev) return null;
    this.load(prev);
    return this.project;
  }

  redo(): Project | null {
    const next = this.history.redo(this.project);
    if (!next) return null;
    this.load(next);
    return this.project;
  }

  setEngine(settings: Partial<EngineSettings>): void {
    this.project.engine = normalizeEngineSettings({ ...this.project.engine, ...settings });
  }

  mixKey(renderedTracks: Iterable<string> = []): string {
    return graphKey(this.project, renderedTracks);
  }

  snapshot(): Project {
    return cloneProject(this.project);
  }
}
