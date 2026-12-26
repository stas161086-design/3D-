import { StudioCore } from "./core/studioCore";
import { engine } from "./engine/audioEngine";
import { projectUsesVst, renderVstNote, renderVstTrack, trackUsesVst } from "./engine/vstRender";
import { host } from "./host";
import { t, type MessageKey } from "./i18n";
import { generateDrumPart, type DrumStyle } from "./shared/drumGen";
import { uid } from "./shared/ids";
import { encodeMidi, parseMidi } from "./shared/midiFile";
import { isDrumKind, needsSample } from "./engine/tones";
import { CHORD_QUALITIES, chordLabel, NOTE_NAMES } from "./shared/chords";
import { generateSessionPart } from "./shared/sessionGen";
import { EFFECT_TYPES, FAMILY_ORDER, INSTRUMENT_PRESETS, makeEffect, presetById } from "./shared/presets";
import { generateBassPart, generateChordPart } from "./shared/partGen";
import {
  createDemoProject,
  createEmptyProject,
  createNote,
  createRegion,
  createTrack,
  findRegion,
  findTrack,
  parseProject,
  projectDuration,
  serializeProject,
} from "./shared/project";
import { GRID, quantizeNotes } from "./shared/quantize";
import { clamp, formatPosition, PPQ, secondsToTicks, ticksPerBar, ticksToSeconds } from "./shared/time";
import type { ChordQuality, EffectType, Locale, NoteEvent, Project, Region, SessionRole, Track, VstParamInfo, VstPluginRef, VstScanItem } from "./shared/types";
import { base64ToBytes, bytesToBase64, decodeWav } from "./shared/wav";

type EditorTab = "piano" | "steps" | "mixer" | "loops" | "audio" | "auto" | "drums" | "session" | "events" | "score" | "smart";

interface HeldNote {
  pitch: number;
  startTick: number;
  velocity: number;
}

const PX_PER_BAR = 160;
const KEYBOARD: Record<string, number> = {
  a: 60, w: 61, s: 62, e: 63, d: 64, f: 65, t: 66, g: 67, y: 68, h: 69, u: 70, j: 71, k: 72,
};

function fxMin(key: string): number {
  if (key === "threshold" || key === "low" || key === "mid" || key === "high") return key === "threshold" ? -60 : -18;
  if (key === "hp" || key === "lp" || key === "midFreq" || key === "freq" || key === "cutoff" || key === "tone" && false) return 20;
  return 0;
}

function fxMax(key: string, value: number): number {
  if (["hp", "lp", "midFreq", "freq", "cutoff", "depth"].includes(key) && value > 2) return Math.max(2000, value * 1.5);
  if (key === "tone" && value > 2) return 8000;
  if (key === "threshold") return 0;
  if (key === "low" || key === "mid" || key === "high") return 18;
  if (key === "ratio" || key === "bits") return 16;
  if (key === "width") return 2;
  return Math.max(1, value * 2 || 1);
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[char] ?? char);
}

function pluginRef(item: VstScanItem, params: VstParamInfo[]): VstPluginRef {
  return {
    path: item.path,
    classId: item.classId,
    name: item.name,
    vendor: item.vendor,
    instrument: item.instrument,
    params: Object.fromEntries(params.map((param) => [String(param.id), param.value])),
  };
}

export function mountApp(root: HTMLElement): void {
  const app = new StudioApp(root);
  app.start();
}

class StudioApp {
  private core = new StudioCore(createDemoProject());
  private get project(): Project { return this.core.project; }
  private set project(value: Project) { this.core.load(value); }
  private get history() { return this.core.history; }
  private locale: Locale = "ru";
  private selectedTrackId: string | null = this.project.tracks[0]?.id ?? null;
  private selectedRegionId: string | null = this.project.tracks[0]?.regions[0]?.id ?? null;
  private tab: EditorTab = "piano";
  private playing = false;
  private recording = false;
  private metronome = false;
  private countIn = true;
  private position = 0;
  private status = "";
  private pianoScrollKey = "";
  private held = new Map<number, HeldNote>();
  private liveOn = new Map<string, string>();
  private recordPerformance = false;
  private performanceLog: { trackId: string; region: Region; start: number }[] = [];
  private drumStyle: DrumStyle = "pop";
  private drumComplexity = 0.45;
  private drumLoudness = 0.7;
  private sessionRole: SessionRole = "keys";
  private sessionIntensity = 0.7;
  private tapTimes: number[] = [];
  private raf = 0;
  private vstPlugins: VstScanItem[] = [];
  private vstParams = new Map<string, VstParamInfo[]>();
  private vstReady = false;
  private vstNote = "";
  private audioOut: "system" | "asio" = "system";
  private asioDriver = "";
  private asioDrivers: string[] = [];
  private asioNote = "";
  private asioSession = 0;
  private asioRecording = false;

  constructor(private root: HTMLElement) {}

  start(): void {
    this.bindKeys();
    this.bindMidi();
    this.render();
    const loop = () => {
      this.tick();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
    engine.onEnded = () => {
      this.playing = false;
      this.position = 0;
      if (this.audioOut === "asio") void host.asioStop();
      engine.setOutputMuted(false);
      this.render();
    };
    void engine.sync(this.project);
    void this.scanVst();
    void this.refreshAsio();
  }

  private tr(key: MessageKey): string {
    return t(this.locale, key);
  }

  private track(): Track | undefined {
    return findTrack(this.project, this.selectedTrackId);
  }

  private region(): Region | undefined {
    return findRegion(this.project, this.selectedRegionId)?.region;
  }

  private commit(mutator: () => void): void {
    this.core.commit(mutator);
    this.vstReady = false;
    engine.clearVstRenders();
    void engine.sync(this.project);
    this.render();
  }

  private syncMix(): void {
    void engine.sync(this.project);
  }

  private tick(): void {
    if (this.playing) this.position = engine.positionTicks(this.project);
    const lcd = this.root.querySelector("[data-lcd]");
    if (lcd) lcd.textContent = formatPosition(this.position, this.project.beatsPerBar);
    this.drawTimeline();
    if (this.tab === "piano") this.drawPiano();
    if (this.tab === "audio") this.drawWave();
    if (this.tab === "auto") this.drawAuto();
    if (this.tab === "mixer") this.drawMeters();
    if (this.tab === "score") this.drawScore();
    const engineStatus = this.root.querySelector("[data-engine-status]");
    if (engineStatus) {
      const status = engine.status();
      engineStatus.textContent = `${status.sampleRate} Hz · ${status.voices}/${status.polyphony} · ${status.lookaheadMs} ms`;
    }
  }

  private render(): void {
    const track = this.track();
    this.root.innerHTML = `
      <div class="app">
        <header class="transport">
          <div class="brand">${this.tr("app")}</div>
          <button data-act="new">${this.tr("newProject")}</button>
          <button data-act="demo">${this.tr("demo")}</button>
          <button data-act="open">${this.tr("open")}</button>
          <button data-act="save">${this.tr("save")}</button>
          <button data-act="import">${this.tr("import")}</button>
          <button data-act="export">${this.tr("exportWav")}</button>
          <button data-act="midi">${this.tr("exportMidi")}</button>
          <button data-act="undo">${this.tr("undo")}</button>
          <button data-act="redo">${this.tr("redo")}</button>
          <button data-act="play" class="${this.playing ? "active" : "primary"}">${this.playing ? this.tr("stop") : this.tr("play")}</button>
          <button data-act="record" class="${this.recording ? "danger" : ""}">${this.tr("record")}</button>
          <div class="lcd" data-lcd>${formatPosition(this.position, this.project.beatsPerBar)}</div>
          <label>${this.tr("tempo")} <input data-tempo type="number" min="40" max="220" value="${this.project.tempo}" style="width:64px"></label>
          <button data-act="metro" class="${this.metronome ? "active" : ""}">${this.tr("metronome")}</button>
          <button data-act="cycle" class="${this.project.cycle.enabled ? "active" : ""}">${this.tr("cycle")}</button>
          <button data-act="count" class="${this.countIn ? "active" : ""}">${this.tr("countIn")}</button>
          <button data-act="tap">${this.tr("tapTempo")}</button>
          <button data-act="marker">${this.tr("addMarker")}</button>
          <label>${this.tr("key")}
            <select data-key-root>${NOTE_NAMES.map((name, index) => `<option value="${index}" ${this.project.keyRoot === index ? "selected" : ""}>${name}</option>`).join("")}</select>
            <select data-key-mode>
              <option value="major" ${this.project.keyMode === "major" ? "selected" : ""}>${this.tr("major")}</option>
              <option value="minor" ${this.project.keyMode === "minor" ? "selected" : ""}>${this.tr("minor")}</option>
            </select>
          </label>
          <div class="spacer"></div>
          <span class="status">${this.status || this.tr("hint")}</span>
          <button data-act="lang">${this.tr("language")}</button>
        </header>
        <div class="workspace">
          <aside class="panel">
            <h2>${this.tr("library")}</h2>
            ${FAMILY_ORDER.map((family) => `
              <h2>${this.tr(family === "drums" ? "drumFamily" : family)}</h2>
              ${INSTRUMENT_PRESETS.filter((preset) => preset.family === family).map((preset) => `
                <div class="preset ${this.track()?.presetId === preset.id ? "selected" : ""}" data-preset="${preset.id}">
                  ${this.locale === "ru" ? preset.nameRu : preset.nameEn}
                  <small>${preset.instrument}</small>
                </div>`).join("")}
            `).join("")}
            <h2>VST3</h2>
            <div class="mini" style="padding:0 10px 6px"><button data-act="scan-vst">${this.tr("scanVst")}</button></div>
            <div class="help">${this.vstNote || this.tr("vstHint")}</div>
            ${this.vstPlugins.map((plugin, index) => `
              <div class="preset" data-vst="${index}">
                ${escapeHtml(plugin.name)}
                <small>${escapeHtml(plugin.vendor)} · ${plugin.instrument ? this.tr("vstInstrument") : this.tr("vstEffect")}</small>
              </div>`).join("")}
            <h2>${this.tr("asio")}</h2>
            <div class="field"><label>${this.tr("asio")}</label>
              <select data-audio-out>
                <option value="system" ${this.audioOut === "system" ? "selected" : ""}>${this.tr("asioSystem")}</option>
                <option value="asio" ${this.audioOut === "asio" ? "selected" : ""}>ASIO</option>
              </select>
            </div>
            <div class="field"><label>ASIO</label>
              <select data-asio-driver>
                ${this.asioDrivers.map((name) => `<option value="${escapeHtml(name)}" ${name === this.asioDriver ? "selected" : ""}>${escapeHtml(name)}</option>`).join("")}
              </select>
            </div>
            <div class="mini" style="padding:0 10px 6px">
              <button data-act="asio-refresh">${this.tr("asioRefresh")}</button>
              <button data-act="asio-panel">${this.tr("asioPanel")}</button>
            </div>
            <div class="help">${this.asioNote || this.tr("asioHint")}</div>
            <h2>${this.tr("engine")}</h2>
            <div class="field"><label>${this.tr("sampleRate")}</label>
              <select data-engine-rate>
                <option value="44100" ${this.project.engine.sampleRate === 44100 ? "selected" : ""}>44100</option>
                <option value="48000" ${this.project.engine.sampleRate === 48000 ? "selected" : ""}>48000</option>
              </select>
            </div>
            <div class="field"><label>${this.tr("polyphony")}</label>
              <select data-engine-poly>
                ${[8, 16, 32, 64].map((value) => `<option value="${value}" ${this.project.engine.polyphony === value ? "selected" : ""}>${value}</option>`).join("")}
              </select>
            </div>
            <div class="field"><label>${this.tr("lookahead")}</label>
              <select data-engine-look>
                ${[80, 180, 300].map((value) => `<option value="${value}" ${this.project.engine.lookaheadMs === value ? "selected" : ""}>${value}</option>`).join("")}
              </select>
            </div>
            <div class="help" data-engine-status>${this.tr("engineHint")}</div>
          </aside>
          <section class="center">
            <div class="tracks">
              <div class="ruler">
                <div class="mini" style="padding:4px 8px;gap:4px">
                  <button data-act="add-inst">${this.tr("addInstrument")}</button>
                  <button data-act="add-audio">${this.tr("addAudio")}</button>
                  <button data-act="add-drums">${this.tr("addDrums")}</button>
                </div>
                <canvas class="timeline" data-ruler height="24"></canvas>
              </div>
              <div class="chord-strip">${this.chordStrip()}</div>
              ${this.project.tracks.map((item) => this.trackRow(item)).join("")}
            </div>
            <div class="editor">
              <div class="tabs">
                ${this.tabButton("piano", "piano")}
                ${this.tabButton("steps", "steps")}
                ${this.tabButton("mixer", "mixer")}
                ${this.tabButton("loops", "loops")}
                ${this.tabButton("audio", "audioEdit")}
                ${this.tabButton("auto", "auto")}
                ${this.tabButton("drums", "drums")}
                ${this.tabButton("session", "session")}
                ${this.tabButton("events", "events")}
                ${this.tabButton("score", "score")}
                ${this.tabButton("smart", "smart")}
              </div>
              <div class="editor-body">${this.editorBody(track)}</div>
            </div>
          </section>
          <aside class="panel right">
            <h2>${this.tr("inspector")}</h2>
            ${this.inspector(track)}
          </aside>
        </div>
      </div>`;
    this.bindUi();
    this.drawTimeline();
    if (this.tab === "piano") this.drawPiano();
    if (this.tab === "audio") this.drawWave();
    if (this.tab === "auto") this.drawAuto();
    if (this.tab === "score") this.drawScore();
  }

  private tabButton(tab: EditorTab, key: MessageKey): string {
    return `<button data-tab="${tab}" class="${this.tab === tab ? "active" : ""}">${this.tr(key)}</button>`;
  }

  private trackRow(track: Track): string {
    return `
      <div class="track-row">
        <div class="track-head ${track.id === this.selectedTrackId ? "selected" : ""}" data-select-track="${track.id}" style="border-left:3px solid ${track.color}">
          <div class="name">${track.name}</div>
          <div class="mini">
            <button data-mute="${track.id}" class="${track.mute ? "active" : ""}">${this.tr("mute")}</button>
            <button data-solo="${track.id}" class="${track.solo ? "active" : ""}">${this.tr("solo")}</button>
            <button data-arm="${track.id}" class="${track.arm ? "danger" : ""}">${this.tr("arm")}</button>
          </div>
        </div>
        <div class="lane"><canvas class="timeline" data-lane="${track.id}" height="64"></canvas></div>
      </div>`;
  }

  private editorBody(track: Track | undefined): string {
    if (this.tab === "mixer") return this.mixerView();
    if (this.tab === "loops") return this.loopsView();
    if (this.tab === "steps") return this.stepsView(track);
    if (this.tab === "drums") return this.drumsView();
    if (this.tab === "session") return this.sessionView(track);
    if (this.tab === "events") return this.eventsView();
    if (this.tab === "score") return `<canvas class="score" data-score height="220"></canvas>`;
    if (this.tab === "smart") return this.smartView(track);
    if (this.tab === "audio") return `<canvas class="wave" data-wave height="220"></canvas>`;
    if (this.tab === "auto") return `<canvas class="auto" data-auto height="220"></canvas><div class="help">${this.tr("auto")}: click to add volume points</div>`;
    return `<canvas class="piano" data-piano height="260"></canvas>`;
  }

  private mixerView(): string {
    const strips = this.project.tracks.map((track) => `
      <div class="strip">
        <strong>${track.name}</strong>
        <div class="meter" data-meter="${track.id}"><span></span></div>
        <label>${this.tr("volume")}<input data-vol="${track.id}" type="range" min="0" max="1.4" step="0.01" value="${track.volume}"></label>
        <label>${this.tr("pan")}<input data-pan="${track.id}" type="range" min="-1" max="1" step="0.01" value="${track.pan}"></label>
        <div class="mini">
          <button data-mute="${track.id}" class="${track.mute ? "active" : ""}">M</button>
          <button data-solo="${track.id}" class="${track.solo ? "active" : ""}">S</button>
        </div>
        <label>${this.tr("insert")}
          <select data-fx="${track.id}">
            <option value="">${this.tr("addFx")}</option>
            ${EFFECT_TYPES.map((fx) => `<option value="${fx}">${this.tr(`fx_${fx}` as "fx_eq")}</option>`).join("")}
          </select>
        </label>
        <small>${track.inserts.map((fx) => fx.type === "vst" ? (fx.vst?.name ?? "VST3") : fx.type).join(", ") || this.tr("empty")}</small>
        <label>${this.tr("send")} 1<input data-send="${track.id}" data-aux="${this.project.auxes[0]?.id ?? ""}" type="range" min="0" max="1" step="0.01" value="${track.sends.find((s) => s.auxId === this.project.auxes[0]?.id)?.amount ?? 0}"></label>
      </div>`).join("");
    const aux = this.project.auxes.map((bus) => `
      <div class="strip">
        <strong>${bus.name}</strong>
        <div class="meter" data-meter-aux="${bus.id}"><span></span></div>
        <label>${this.tr("volume")}<input data-aux-vol="${bus.id}" type="range" min="0" max="1.4" step="0.01" value="${bus.volume}"></label>
        <small>${bus.inserts.map((fx) => fx.type).join(", ")}</small>
      </div>`).join("");
    return `<div class="strip-row">${strips}${aux}
      <div class="strip">
        <strong>${this.tr("master")}</strong>
        <div class="meter" data-meter-master><span></span></div>
        <label>${this.tr("volume")}<input data-master type="range" min="0" max="1.4" step="0.01" value="${this.project.master.volume}"></label>
        <button data-act="master-lim">Limiter</button>
      </div>
    </div>`;
  }

  private loopsView(): string {
    const scenes = 4;
    const header = `<div class="loop-row"><div></div>${Array.from({ length: scenes }, (_, i) => `<button class="scene-btn" data-scene="${i}">${this.tr("scene")} ${i + 1}</button>`).join("")}</div>`;
    const rows = this.project.tracks.map((track) => {
      const cells = Array.from({ length: scenes }, (_, scene) => {
        const cell = track.liveCells.find((item) => item.scene === scene);
        const on = this.liveOn.get(track.id) === cell?.id;
        return `<div class="cell ${on ? "on" : ""}" data-cell-track="${track.id}" data-cell-scene="${scene}">${cell?.region?.name ?? this.tr("empty")}</div>`;
      }).join("");
      return `<div class="loop-row"><div>${track.name}</div>${cells}</div>`;
    }).join("");
    return `<div class="loops">${header}${rows}
      <div class="mini" style="padding:4px">
        <button data-act="capture-loops">${this.tr("launch")}</button>
        <button data-act="rec-perf" class="${this.recordPerformance ? "active" : ""}">${this.tr("recordPerf")}</button>
      </div>
      <div class="help">Click a cell to copy the selected region into the grid, then launch it. Scene buttons start a column.</div>
    </div>`;
  }

  private stepsView(track: Track | undefined): string {
    const region = this.region();
    if (!track || !region || track.type !== "instrument") return `<div class="help">${this.tr("noSelection")}</div>`;
    const rows = isDrumKind(track.instrument) ? [36, 38, 42, 46] : [60, 62, 64, 67];
    const labels = isDrumKind(track.instrument) ? ["Kick", "Snare", "Hat", "Open"] : ["C4", "D4", "E4", "G4"];
    return `<div class="steps">${rows.map((pitch, row) => `
      <div class="step-row"><div>${labels[row]}</div>
        ${Array.from({ length: 16 }, (_, step) => {
          const start = step * (PPQ / 4);
          const on = region.notes.some((note) => note.pitch === pitch && Math.abs(note.start - start) < 20);
          return `<div class="step ${on ? "on" : ""}" data-step="${step}" data-pitch="${pitch}"></div>`;
        }).join("")}
      </div>`).join("")}</div>`;
  }

  private drumsView(): string {
    return `
      <div class="field"><label>${this.tr("style")}</label>
        <select data-drum-style>
          ${["pop", "rock", "hiphop", "electronic"].map((style) => `<option value="${style}" ${this.drumStyle === style ? "selected" : ""}>${style}</option>`).join("")}
        </select>
      </div>
      <div class="field"><label>${this.tr("complexity")} ${this.drumComplexity.toFixed(2)}</label><input data-drum-c type="range" min="0" max="1" step="0.01" value="${this.drumComplexity}"></div>
      <div class="field"><label>${this.tr("loudness")} ${this.drumLoudness.toFixed(2)}</label><input data-drum-l type="range" min="0" max="1" step="0.01" value="${this.drumLoudness}"></div>
      <div class="field"><button data-act="gen-drums">${this.tr("generate")}</button></div>
      <div class="help">Creates an original drum part on the selected drum track. Edit it afterwards in the piano roll.</div>`;
  }

  private chordStrip(): string {
    const chords = this.project.chords.map((chord) => `
      <label class="chord">${chordLabel(chord)}
        <select data-chord-root="${chord.id}">${NOTE_NAMES.map((name, index) => `<option value="${index}" ${chord.root === index ? "selected" : ""}>${name}</option>`).join("")}</select>
        <select data-chord-quality="${chord.id}">${CHORD_QUALITIES.map((quality) => `<option value="${quality}" ${chord.quality === quality ? "selected" : ""}>${quality}</option>`).join("")}</select>
      </label>`).join("");
    const markers = this.project.markers.map((marker) => `<button data-marker="${marker.id}">${escapeHtml(marker.name)}</button>`).join("");
    return `<strong>${this.tr("chords")}</strong>${chords}<button data-act="add-chord">+</button><strong>${this.tr("markers")}</strong>${markers || `<span class="help">${this.tr("empty")}</span>`}`;
  }

  private sessionView(track: Track | undefined): string {
    if (!track || track.type !== "instrument") return `<div class="help">${this.tr("noSelection")}</div>`;
    return `
      <div class="field"><label>${this.tr("session")}</label>
        <select data-session-role>
          ${(["drums", "bass", "keys"] as SessionRole[]).map((role) => `<option value="${role}" ${this.sessionRole === role ? "selected" : ""}>${this.tr(role === "drums" ? "drumFamily" : role)}</option>`).join("")}
        </select>
      </div>
      <div class="field"><label>${this.tr("style")}</label>
        <select data-drum-style>${["pop", "rock", "hiphop", "electronic"].map((style) => `<option value="${style}" ${this.drumStyle === style ? "selected" : ""}>${style}</option>`).join("")}</select>
      </div>
      <div class="field"><label>${this.tr("complexity")} ${this.drumComplexity.toFixed(2)}</label><input data-drum-c type="range" min="0" max="1" step="0.01" value="${this.drumComplexity}"></div>
      <div class="field"><label>${this.tr("intensity")} ${this.sessionIntensity.toFixed(2)}</label><input data-session-i type="range" min="0" max="1" step="0.01" value="${this.sessionIntensity}"></div>
      <div class="field"><button data-act="gen-session">${this.tr("generate")}</button></div>
      <div class="help">${this.tr("sessionHint")}</div>`;
  }

  private eventsView(): string {
    const region = this.region();
    if (!region) return `<div class="help">${this.tr("noSelection")}</div>`;
    const rows = region.notes.map((note) => `<tr><td>${note.pitch}</td><td>${note.start}</td><td>${note.length}</td><td>${note.velocity}</td></tr>`).join("");
    return `<table class="events"><thead><tr><th>${this.tr("pitch")}</th><th>${this.tr("start")}</th><th>${this.tr("length")}</th><th>${this.tr("velocity")}</th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  private smartView(track: Track | undefined): string {
    if (!track) return `<div class="help">${this.tr("noSelection")}</div>`;
    const tone = track.tone ?? { mode: 0, color: 0.5, motion: 0.3 };
    return `
      <div class="smart">
        <div class="field"><label>${this.tr("volume")}</label><input data-insp-vol type="range" min="0" max="1.4" step="0.01" value="${track.volume}"></div>
        <div class="field"><label>${this.tr("color")} ${tone.color.toFixed(2)}</label><input data-tone-color type="range" min="0" max="1" step="0.01" value="${tone.color}"></div>
        <div class="field"><label>${this.tr("motion")} ${tone.motion.toFixed(2)}</label><input data-tone-motion type="range" min="0" max="1" step="0.01" value="${tone.motion}"></div>
        ${track.inserts.filter((slot) => slot.type !== "vst").map((slot) => Object.entries(slot.params).slice(0, 3).map(([key, value]) => `
          <div class="field"><label>${slot.type} ${key}</label><input data-fx-param="${slot.id}" data-fx-key="${key}" type="range" min="0" max="${Math.max(1, value * 2 || 1)}" step="0.01" value="${value}"></div>`).join("")).join("")}
      </div>`;
  }

  private inspector(track: Track | undefined): string {
    const region = this.region();
    if (!track) return `<div class="help">${this.tr("noSelection")}</div>`;
    return `
      <div class="field"><label>${this.tr("track")}</label><input data-track-name value="${track.name}"></div>
      <div class="field"><label>${this.tr("volume")}</label><input data-insp-vol type="range" min="0" max="1.4" step="0.01" value="${track.volume}"></div>
      <div class="field"><label>${this.tr("pan")}</label><input data-insp-pan type="range" min="-1" max="1" step="0.01" value="${track.pan}"></div>
      ${track.type === "instrument" ? `<div class="field"><label>${this.tr("instrument")}</label><div>${this.locale === "ru" ? presetById(track.presetId).nameRu : presetById(track.presetId).nameEn}</div></div>` : ""}
      ${track.type === "instrument" && track.instrument !== "synth" && track.instrument !== "drums" && track.instrument !== "external" ? `
        <div class="field"><label>${this.tr("color")} ${(track.tone?.color ?? 0.5).toFixed(2)}</label><input data-tone-color type="range" min="0" max="1" step="0.01" value="${track.tone?.color ?? 0.5}"></div>
        <div class="field"><label>${this.tr("motion")} ${(track.tone?.motion ?? 0.3).toFixed(2)}</label><input data-tone-motion type="range" min="0" max="1" step="0.01" value="${track.tone?.motion ?? 0.3}"></div>` : ""}
      ${needsSample(track.instrument) ? `<div class="field"><button data-act="sample">${this.tr("loadSample")}</button></div>` : ""}
      ${track.type === "instrument" && !isDrumKind(track.instrument) ? `<div class="field"><button data-act="gen-part">${this.tr("generatePart")}</button></div>` : ""}
      ${track.type === "instrument" ? `
        <div class="field"><label>${this.tr("transpose")}</label><input data-midi-transpose type="number" min="-24" max="24" value="${track.midiFx?.transpose ?? 0}"></div>
        <div class="mini" style="padding:0 12px">
          <button data-act="midi-chord" class="${track.midiFx?.chord ? "active" : ""}">${this.tr("chordFx")}</button>
          <button data-act="midi-arp" class="${track.midiFx?.arp ? "active" : ""}">${this.tr("arp")}</button>
          <button data-act="humanize">${this.tr("humanize")}</button>
          <button data-act="bounce">${this.tr("bounce")}</button>
        </div>` : `<div class="field"><button data-act="bounce">${this.tr("bounce")}</button></div>`}
      ${track.inserts.filter((slot) => slot.type !== "vst").map((slot) => `
        <div class="field"><label>${this.tr(`fx_${slot.type}` as "fx_eq")}</label><button data-clear-insert="${slot.id}">${this.tr("remove")}</button></div>
        ${Object.entries(slot.params).map(([key, value]) => `
          <div class="field"><label>${key} ${Number(value).toFixed(2)}</label>
            <input data-fx-param="${slot.id}" data-fx-key="${key}" type="range" min="${fxMin(key)}" max="${fxMax(key, value)}" step="0.01" value="${value}">
          </div>`).join("")}`).join("")}
      ${track.vst ? `<div class="field"><label>VST3</label><div>${escapeHtml(track.vst.name)}</div><button data-act="plugin-window">${this.tr("pluginWindow")}</button><button data-act="clear-vst">${this.tr("remove")}</button></div>
        ${(this.vstParams.get(track.id) ?? []).slice(0, 12).map((param) => `
          <div class="field"><label>${escapeHtml(param.title)}</label>
            <input data-vst-param="${param.id}" type="range" min="0" max="1" step="0.01" value="${track.vst?.params[String(param.id)] ?? param.value}">
          </div>`).join("")}` : ""}
      ${track.inserts.filter((slot) => slot.type === "vst" && slot.vst).map((slot) => `
        <div class="field"><label>${escapeHtml(slot.vst?.name ?? "VST3")}</label>
          <button data-plugin-window="${slot.id}">${this.tr("pluginWindow")}</button>
          <button data-clear-insert="${slot.id}">${this.tr("remove")}</button>
        </div>
        ${(this.vstParams.get(slot.id) ?? []).slice(0, 8).map((param) => `
          <div class="field"><label>${escapeHtml(param.title)}</label>
            <input data-vst-insert="${slot.id}" data-vst-param="${param.id}" type="range" min="0" max="1" step="0.01" value="${slot.vst?.params[String(param.id)] ?? param.value}">
          </div>`).join("")}`).join("")}
      ${region ? `
        <div class="field"><label>${this.tr("region")}</label><input data-region-name value="${region.name}"></div>
        <div class="field"><label>${this.tr("start")}</label><input data-region-start type="number" value="${region.start}"></div>
        <div class="field"><label>${this.tr("length")}</label><input data-region-length type="number" value="${region.length}"></div>
        <div class="field"><label>${this.tr("loop")}</label><input data-region-loop type="number" min="1" max="16" value="${region.loopCount}"></div>
        <div class="mini" style="padding:0 12px">
          <button data-act="quantize">${this.tr("quantize")}</button>
          <button data-act="split">${this.tr("split")}</button>
          <button data-act="dup">${this.tr("duplicate")}</button>
          <button data-act="del">${this.tr("remove")}</button>
        </div>
        ${region.audio ? `
          <div class="field"><label>${this.tr("fadeIn")}</label><input data-fade-in type="number" step="0.01" value="${region.audio.fadeIn}"></div>
          <div class="field"><label>${this.tr("fadeOut")}</label><input data-fade-out type="number" step="0.01" value="${region.audio.fadeOut}"></div>
          <div class="field"><label>${this.tr("gain")}</label><input data-clip-gain type="number" step="0.05" value="${region.audio.gain}"></div>
        ` : ""}
      ` : `<div class="help">${this.tr("noSelection")}</div>`}
    `;
  }

  private bindUi(): void {
    this.root.querySelectorAll<HTMLElement>("[data-act]").forEach((el) => {
      el.addEventListener("click", () => void this.onAction(el.dataset.act ?? ""));
    });
    this.root.querySelectorAll<HTMLElement>("[data-tab]").forEach((el) => {
      el.addEventListener("click", () => {
        this.tab = el.dataset.tab as EditorTab;
        this.render();
      });
    });
    this.root.querySelectorAll<HTMLElement>("[data-preset]").forEach((el) => {
      el.addEventListener("click", () => this.applyPreset(el.dataset.preset ?? ""));
    });
    this.root.querySelectorAll<HTMLElement>("[data-vst]").forEach((el) => {
      el.addEventListener("click", () => void this.assignVst(Number(el.dataset.vst)));
    });
    this.bindVstControls();
    this.root.querySelectorAll<HTMLElement>("[data-select-track]").forEach((el) => {
      el.addEventListener("click", () => {
        this.selectedTrackId = el.dataset.selectTrack ?? null;
        const track = this.track();
        this.selectedRegionId = track?.regions[0]?.id ?? null;
        this.render();
      });
    });
    this.root.querySelectorAll<HTMLElement>("[data-mute]").forEach((el) => el.addEventListener("click", (event) => {
      event.stopPropagation();
      this.commit(() => { const track = findTrack(this.project, el.dataset.mute ?? null); if (track) track.mute = !track.mute; });
    }));
    this.root.querySelectorAll<HTMLElement>("[data-solo]").forEach((el) => el.addEventListener("click", (event) => {
      event.stopPropagation();
      this.commit(() => { const track = findTrack(this.project, el.dataset.solo ?? null); if (track) track.solo = !track.solo; });
    }));
    this.root.querySelectorAll<HTMLElement>("[data-arm]").forEach((el) => el.addEventListener("click", (event) => {
      event.stopPropagation();
      this.commit(() => { const track = findTrack(this.project, el.dataset.arm ?? null); if (track) track.arm = !track.arm; });
    }));
    this.root.querySelector<HTMLSelectElement>("[data-key-root]")?.addEventListener("change", (event) => {
      this.commit(() => { this.project.keyRoot = Number((event.target as HTMLSelectElement).value); });
    });
    this.root.querySelector<HTMLSelectElement>("[data-key-mode]")?.addEventListener("change", (event) => {
      this.commit(() => { this.project.keyMode = (event.target as HTMLSelectElement).value === "minor" ? "minor" : "major"; });
    });
    this.root.querySelectorAll<HTMLSelectElement>("[data-chord-root]").forEach((el) => el.addEventListener("change", () => {
      this.commit(() => {
        const chord = this.project.chords.find((item) => item.id === el.dataset.chordRoot);
        if (chord) chord.root = Number(el.value);
      });
    }));
    this.root.querySelectorAll<HTMLSelectElement>("[data-chord-quality]").forEach((el) => el.addEventListener("change", () => {
      this.commit(() => {
        const chord = this.project.chords.find((item) => item.id === el.dataset.chordQuality);
        if (chord) chord.quality = el.value as ChordQuality;
      });
    }));
    this.root.querySelectorAll<HTMLElement>("[data-marker]").forEach((el) => el.addEventListener("click", () => {
      const marker = this.project.markers.find((item) => item.id === el.dataset.marker);
      if (!marker) return;
      this.position = marker.start;
      if (this.playing) engine.seek(this.position);
      this.render();
    }));
    this.root.querySelector<HTMLSelectElement>("[data-session-role]")?.addEventListener("change", (event) => {
      this.sessionRole = (event.target as HTMLSelectElement).value as SessionRole;
    });
    this.root.querySelector<HTMLInputElement>("[data-session-i]")?.addEventListener("change", (event) => {
      this.sessionIntensity = Number((event.target as HTMLInputElement).value);
      this.render();
    });
    this.root.querySelector<HTMLInputElement>("[data-midi-transpose]")?.addEventListener("change", (event) => {
      const track = this.track();
      if (!track) return;
      this.commit(() => {
        track.midiFx = { ...(track.midiFx ?? { transpose: 0, chord: false, arp: false, arpRate: 120, arpOctaves: 1 }), transpose: Number((event.target as HTMLInputElement).value) };
      });
    });
    this.root.querySelectorAll<HTMLInputElement>("[data-fx-param]").forEach((el) => el.addEventListener("input", () => {
      const track = this.track();
      const slot = track?.inserts.find((item) => item.id === el.dataset.fxParam);
      if (!track || !slot || !el.dataset.fxKey) return;
      slot.params[el.dataset.fxKey] = Number(el.value);
      this.syncMix();
    }));
    this.root.querySelector<HTMLInputElement>("[data-tempo]")?.addEventListener("change", (event) => {
      const value = Number((event.target as HTMLInputElement).value);
      this.commit(() => { this.project.tempo = clamp(value, 40, 220); });
    });
    this.root.querySelector<HTMLSelectElement>("[data-engine-rate]")?.addEventListener("change", (event) => {
      const sampleRate = Number((event.target as HTMLSelectElement).value) === 48000 ? 48000 : 44100;
      this.commit(() => this.core.setEngine({ sampleRate }));
    });
    this.root.querySelector<HTMLSelectElement>("[data-engine-poly]")?.addEventListener("change", (event) => {
      this.core.setEngine({ polyphony: Number((event.target as HTMLSelectElement).value) });
      this.syncMix();
    });
    this.root.querySelector<HTMLSelectElement>("[data-engine-look]")?.addEventListener("change", (event) => {
      this.core.setEngine({ lookaheadMs: Number((event.target as HTMLSelectElement).value) });
      this.syncMix();
    });
    this.root.querySelector<HTMLSelectElement>("[data-audio-out]")?.addEventListener("change", (event) => {
      this.audioOut = (event.target as HTMLSelectElement).value === "asio" ? "asio" : "system";
      this.render();
    });
    this.root.querySelector<HTMLSelectElement>("[data-asio-driver]")?.addEventListener("change", (event) => {
      this.asioDriver = (event.target as HTMLSelectElement).value;
    });
    this.bindMixer();
    this.bindInspector();
    this.bindLanes();
    this.bindPiano();
    this.bindSteps();
    this.bindLoops();
    this.bindDrums();
    this.bindAuto();
  }

  private bindMixer(): void {
    this.root.querySelectorAll<HTMLInputElement>("[data-vol]").forEach((el) => el.addEventListener("input", () => {
      const track = findTrack(this.project, el.dataset.vol ?? null);
      if (track) { track.volume = Number(el.value); this.syncMix(); }
    }));
    this.root.querySelectorAll<HTMLInputElement>("[data-pan]").forEach((el) => el.addEventListener("input", () => {
      const track = findTrack(this.project, el.dataset.pan ?? null);
      if (track) { track.pan = Number(el.value); this.syncMix(); }
    }));
    this.root.querySelectorAll<HTMLSelectElement>("[data-fx]").forEach((el) => el.addEventListener("change", () => {
      const track = findTrack(this.project, el.dataset.fx ?? null);
      if (!track || !el.value || track.inserts.length >= 8) return;
      this.commit(() => track.inserts.push(makeEffect(el.value as EffectType)));
    }));
    this.root.querySelectorAll<HTMLInputElement>("[data-send]").forEach((el) => el.addEventListener("input", () => {
      const track = findTrack(this.project, el.dataset.send ?? null);
      const auxId = el.dataset.aux ?? "";
      if (!track) return;
      const existing = track.sends.find((send) => send.auxId === auxId);
      if (existing) existing.amount = Number(el.value);
      else track.sends.push({ auxId, amount: Number(el.value) });
      this.syncMix();
    }));
    this.root.querySelectorAll<HTMLInputElement>("[data-aux-vol]").forEach((el) => el.addEventListener("input", () => {
      const aux = this.project.auxes.find((item) => item.id === el.dataset.auxVol);
      if (aux) { aux.volume = Number(el.value); this.syncMix(); }
    }));
    this.root.querySelector<HTMLInputElement>("[data-master]")?.addEventListener("input", (event) => {
      this.project.master.volume = Number((event.target as HTMLInputElement).value);
      this.syncMix();
    });
  }

  private bindInspector(): void {
    const track = this.track();
    const region = this.region();
    this.root.querySelector<HTMLInputElement>("[data-track-name]")?.addEventListener("change", (event) => {
      if (track) this.commit(() => { track.name = (event.target as HTMLInputElement).value; });
    });
    this.root.querySelector<HTMLInputElement>("[data-insp-vol]")?.addEventListener("input", (event) => {
      if (track) { track.volume = Number((event.target as HTMLInputElement).value); this.syncMix(); }
    });
    this.root.querySelector<HTMLInputElement>("[data-insp-pan]")?.addEventListener("input", (event) => {
      if (track) { track.pan = Number((event.target as HTMLInputElement).value); this.syncMix(); }
    });
    this.root.querySelector<HTMLInputElement>("[data-tone-color]")?.addEventListener("input", (event) => {
      if (!track) return;
      track.tone = { ...(track.tone ?? { mode: 0, color: 0.5, motion: 0.3 }), color: Number((event.target as HTMLInputElement).value) };
      this.syncMix();
    });
    this.root.querySelector<HTMLInputElement>("[data-tone-motion]")?.addEventListener("input", (event) => {
      if (!track) return;
      track.tone = { ...(track.tone ?? { mode: 0, color: 0.5, motion: 0.3 }), motion: Number((event.target as HTMLInputElement).value) };
      this.syncMix();
    });
    if (!region) return;
    this.root.querySelector<HTMLInputElement>("[data-region-name]")?.addEventListener("change", (event) => {
      this.commit(() => { region.name = (event.target as HTMLInputElement).value; });
    });
    this.root.querySelector<HTMLInputElement>("[data-region-start]")?.addEventListener("change", (event) => {
      this.commit(() => { region.start = Math.max(0, Number((event.target as HTMLInputElement).value)); });
    });
    this.root.querySelector<HTMLInputElement>("[data-region-length]")?.addEventListener("change", (event) => {
      this.commit(() => { region.length = Math.max(PPQ / 4, Number((event.target as HTMLInputElement).value)); });
    });
    this.root.querySelector<HTMLInputElement>("[data-region-loop]")?.addEventListener("change", (event) => {
      this.commit(() => { region.loopCount = clamp(Number((event.target as HTMLInputElement).value), 1, 16); });
    });
    this.root.querySelector<HTMLInputElement>("[data-fade-in]")?.addEventListener("change", (event) => {
      if (region.audio) this.commit(() => { region.audio!.fadeIn = Math.max(0, Number((event.target as HTMLInputElement).value)); });
    });
    this.root.querySelector<HTMLInputElement>("[data-fade-out]")?.addEventListener("change", (event) => {
      if (region.audio) this.commit(() => { region.audio!.fadeOut = Math.max(0, Number((event.target as HTMLInputElement).value)); });
    });
    this.root.querySelector<HTMLInputElement>("[data-clip-gain]")?.addEventListener("change", (event) => {
      if (region.audio) this.commit(() => { region.audio!.gain = Math.max(0, Number((event.target as HTMLInputElement).value)); });
    });
  }

  private xToTick(x: number, width: number): number {
    const bars = Math.max(8, projectDuration(this.project) / ticksPerBar(this.project.beatsPerBar));
    return (x / width) * bars * ticksPerBar(this.project.beatsPerBar);
  }

  private bindLanes(): void {
    this.root.querySelectorAll<HTMLCanvasElement>("[data-lane]").forEach((canvas) => {
      canvas.addEventListener("pointerdown", (event) => {
        const track = findTrack(this.project, canvas.dataset.lane ?? null);
        if (!track) return;
        this.selectedTrackId = track.id;
        const rect = canvas.getBoundingClientRect();
        const tick = this.xToTick(event.clientX - rect.left, rect.width);
        const hit = [...track.regions].reverse().find((region) => tick >= region.start && tick <= region.start + region.length * region.loopCount);
        if (hit) {
          this.selectedRegionId = hit.id;
          const startX = event.clientX;
          const origin = hit.start;
          const move = (ev: PointerEvent) => {
            const dt = this.xToTick(ev.clientX - rect.left, rect.width) - this.xToTick(startX - rect.left, rect.width);
            hit.start = Math.max(0, Math.round(origin + dt));
            this.drawTimeline();
          };
          const up = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
            this.history.snapshot(this.project);
            void engine.sync(this.project);
            this.render();
          };
          window.addEventListener("pointermove", move);
          window.addEventListener("pointerup", up);
        } else if (track.type === "instrument") {
          this.commit(() => {
            const region = createRegion({ name: track.name, start: Math.round(tick / (PPQ / 4)) * (PPQ / 4), length: ticksPerBar(), color: track.color });
            track.regions.push(region);
            this.selectedRegionId = region.id;
          });
        } else {
          this.position = tick;
          this.render();
        }
      });
    });
    this.root.querySelector<HTMLCanvasElement>("[data-ruler]")?.addEventListener("pointerdown", (event) => {
      const canvas = event.currentTarget as HTMLCanvasElement;
      const rect = canvas.getBoundingClientRect();
      this.position = Math.max(0, this.xToTick(event.clientX - rect.left, rect.width));
      if (this.playing) engine.seek(this.position);
      this.drawTimeline();
    });
  }

  private bindPiano(): void {
    const canvas = this.root.querySelector<HTMLCanvasElement>("[data-piano]");
    const region = this.region();
    if (!canvas || !region) return;
    canvas.addEventListener("pointerdown", (event) => {
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      if (x < 36) {
        const pitch = 84 - Math.floor((y / rect.height) * 60);
        const track = this.track();
        if (track) void this.preview(track, pitch);
        return;
      }
      const pitch = 84 - Math.floor((y / rect.height) * 60);
      const tick = ((x - 36) / (rect.width - 36)) * region.length;
      const hit = region.notes.find((note) => note.pitch === pitch && tick >= note.start && tick <= note.start + note.length);
      if (hit && event.shiftKey) {
        this.commit(() => { region.notes = region.notes.filter((note) => note.id !== hit.id); });
        return;
      }
      if (hit) {
        const origin = hit.start;
        const startX = event.clientX;
        const move = (ev: PointerEvent) => {
          const dt = ((ev.clientX - startX) / (rect.width - 36)) * region.length;
          hit.start = clamp(Math.round(origin + dt), 0, region.length - 20);
          this.drawPiano();
        };
        const up = () => {
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", up);
          void engine.sync(this.project);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
        return;
      }
      this.commit(() => {
        region.notes.push(createNote(pitch, Math.round(tick / GRID.sixteenth) * GRID.sixteenth, GRID.sixteenth, 100));
      });
    });
  }

  private bindSteps(): void {
    this.root.querySelectorAll<HTMLElement>("[data-step]").forEach((el) => el.addEventListener("click", () => {
      const region = this.region();
      if (!region) return;
      const step = Number(el.dataset.step);
      const pitch = Number(el.dataset.pitch);
      const start = step * (PPQ / 4);
      this.commit(() => {
        const existing = region.notes.find((note) => note.pitch === pitch && Math.abs(note.start - start) < 20);
        if (existing) region.notes = region.notes.filter((note) => note.id !== existing.id);
        else region.notes.push(createNote(pitch, start, PPQ / 8, 104));
      });
    }));
  }

  private bindLoops(): void {
    this.root.querySelectorAll<HTMLElement>("[data-cell-track]").forEach((el) => el.addEventListener("click", () => {
      const track = findTrack(this.project, el.dataset.cellTrack ?? null);
      const scene = Number(el.dataset.cellScene);
      const selected = this.region();
      if (!track) return;
      let cell = track.liveCells.find((item) => item.scene === scene);
      if (!cell) {
        cell = { id: uid("cell"), scene, region: null };
        track.liveCells.push(cell);
      }
      if (!cell.region && selected) cell.region = structuredClone(selected);
      if (!cell.region) return;
      if (this.liveOn.get(track.id) === cell.id) {
        engine.stopLive(track.id);
        this.liveOn.delete(track.id);
      } else {
        engine.launchLive(track, cell.region, this.project);
        this.liveOn.set(track.id, cell.id);
        if (trackUsesVst(track)) this.vstReady = false;
        if (this.recordPerformance) this.performanceLog.push({ trackId: track.id, region: cell.region, start: this.position });
        if (!this.playing) void this.togglePlay();
      }
      this.render();
    }));
    this.root.querySelectorAll<HTMLElement>("[data-scene]").forEach((el) => el.addEventListener("click", () => {
      const scene = Number(el.dataset.scene);
      for (const track of this.project.tracks) {
        const cell = track.liveCells.find((item) => item.scene === scene && item.region);
        if (cell?.region) {
          engine.launchLive(track, cell.region, this.project);
          if (trackUsesVst(track)) this.vstReady = false;
          this.liveOn.set(track.id, cell.id);
          if (this.recordPerformance) this.performanceLog.push({ trackId: track.id, region: cell.region, start: this.position });
        }
      }
      if (!this.playing) void this.togglePlay();
      this.render();
    }));
  }

  private bindDrums(): void {
    this.root.querySelector<HTMLSelectElement>("[data-drum-style]")?.addEventListener("change", (event) => {
      this.drumStyle = (event.target as HTMLSelectElement).value as DrumStyle;
    });
    this.root.querySelector<HTMLInputElement>("[data-drum-c]")?.addEventListener("input", (event) => {
      this.drumComplexity = Number((event.target as HTMLInputElement).value);
    });
    this.root.querySelector<HTMLInputElement>("[data-drum-l]")?.addEventListener("input", (event) => {
      this.drumLoudness = Number((event.target as HTMLInputElement).value);
    });
  }

  private bindAuto(): void {
    const canvas = this.root.querySelector<HTMLCanvasElement>("[data-auto]");
    const track = this.track();
    if (!canvas || !track) return;
    canvas.addEventListener("pointerdown", (event) => {
      const rect = canvas.getBoundingClientRect();
      const tick = Math.round(this.xToTick(event.clientX - rect.left, rect.width));
      const value = clamp(1.2 * (1 - (event.clientY - rect.top) / rect.height), 0, 1.4);
      this.commit(() => {
        track.automationVolume.push({ tick, value });
        track.automationVolume.sort((a, b) => a.tick - b.tick);
      });
    });
  }

  private async onAction(action: string): Promise<void> {
    if (action === "new") {
      this.project = createEmptyProject();
      this.selectedTrackId = null;
      this.selectedRegionId = null;
      this.history.clear();
      this.position = 0;
      this.vstReady = false;
      engine.clearVstRenders();
      void engine.sync(this.project);
      this.render();
    } else if (action === "demo") {
      this.project = createDemoProject();
      this.selectedTrackId = this.project.tracks[0]?.id ?? null;
      this.selectedRegionId = this.project.tracks[0]?.regions[0]?.id ?? null;
      this.history.clear();
      this.vstReady = false;
      engine.clearVstRenders();
      void engine.sync(this.project);
      this.render();
    } else if (action === "save") {
      await host.saveProject(this.project.name, serializeProject(this.project));
      this.status = this.tr("saved");
      this.render();
    } else if (action === "open") {
      const text = await host.openProject();
      if (!text) return;
      this.project = parseProject(text);
      this.selectedTrackId = this.project.tracks[0]?.id ?? null;
      this.selectedRegionId = this.project.tracks[0]?.regions[0]?.id ?? null;
      this.status = this.tr("opened");
      this.vstReady = false;
      engine.clearVstRenders();
      void engine.sync(this.project);
      this.render();
    } else if (action === "import") await this.importFile();
    else if (action === "export") await this.exportWav();
    else if (action === "midi") await this.exportMidi();
    else if (action === "undo") {
      if (this.core.undo()) { this.vstReady = false; engine.clearVstRenders(); void engine.sync(this.project); this.render(); }
    } else if (action === "redo") {
      if (this.core.redo()) { this.vstReady = false; engine.clearVstRenders(); void engine.sync(this.project); this.render(); }
    } else if (action === "play") await this.togglePlay();
    else if (action === "record") await this.toggleRecord();
    else if (action === "metro") { this.metronome = !this.metronome; engine.setMetronome(this.metronome); this.render(); }
    else if (action === "cycle") { this.project.cycle.enabled = !this.project.cycle.enabled; this.render(); }
    else if (action === "count") { this.countIn = !this.countIn; this.render(); }
    else if (action === "lang") { this.locale = this.locale === "ru" ? "en" : "ru"; this.render(); }
    else if (action === "scan-vst") await this.scanVst();
    else if (action === "plugin-window") await this.openPluginWindow();
    else if (action === "asio-refresh") await this.refreshAsio();
    else if (action === "asio-panel") await this.openAsioPanel();
    else if (action === "clear-vst") {
      const track = this.track();
      if (track) this.commit(() => { track.vst = null; });
    }
    else if (action === "add-inst") this.addTrack("instrument", "synth");
    else if (action === "add-audio") this.addTrack("audio", "sampler");
    else if (action === "add-drums") this.addTrack("instrument", "drums");
    else if (action === "quantize") {
      const region = this.region();
      if (region) this.commit(() => { region.notes = quantizeNotes(region.notes, GRID.sixteenth); });
    } else if (action === "split") this.splitRegion();
    else if (action === "dup") this.duplicateRegion();
    else if (action === "del") this.deleteRegion();
    else if (action === "gen-drums") this.generateDrums();
    else if (action === "gen-session") this.generateSession();
    else if (action === "add-chord") this.addChord();
    else if (action === "marker") this.addMarker();
    else if (action === "tap") this.tapTempo();
    else if (action === "humanize") this.humanize();
    else if (action === "bounce") void this.bounceTrack();
    else if (action === "midi-chord" || action === "midi-arp") this.toggleMidiFx(action === "midi-chord" ? "chord" : "arp");
    else if (action === "gen-part") this.generatePart();
    else if (action === "sample") await this.loadSample();
    else if (action === "master-lim") this.commit(() => {
      if (!this.project.master.inserts.some((fx) => fx.type === "limiter")) this.project.master.inserts.push(makeEffect("limiter"));
    });
    else if (action === "rec-perf") {
      this.recordPerformance = !this.recordPerformance;
      if (!this.recordPerformance) this.commitPerformance();
      this.render();
    } else if (action === "capture-loops") {
      for (const track of this.project.tracks) {
        const region = track.regions[0];
        if (!region) continue;
        if (!track.liveCells.some((cell) => cell.scene === 0)) {
          track.liveCells.push({ id: uid("cell"), scene: 0, region: structuredClone(region) });
        }
      }
      this.render();
    }
  }

  private addTrack(type: Track["type"], instrument: Track["instrument"]): void {
    this.commit(() => {
      const track = createTrack(type, this.project.tracks.length, instrument);
      if (instrument === "drums") {
        track.presetId = "kit-studio";
        track.name = this.locale === "ru" ? "Барабаны" : "Drums";
      }
      this.project.tracks.push(track);
      this.selectedTrackId = track.id;
    });
  }

  private applyPreset(id: string): void {
    const track = this.track();
    const preset = presetById(id);
    if (!track || track.type !== "instrument") return;
    this.commit(() => {
      track.presetId = preset.id;
      track.instrument = preset.instrument;
      track.synth = { ...preset.synth };
      track.tone = { ...preset.tone };
      track.sampleMode = preset.sampleMode;
      track.vst = null;
    });
  }

  private splitRegion(): void {
    const found = findRegion(this.project, this.selectedRegionId);
    if (!found) return;
    const { track, region } = found;
    const cut = this.position - region.start;
    if (cut <= 0 || cut >= region.length) return;
    this.commit(() => {
      const right = createRegion({
        name: region.name,
        start: region.start + cut,
        length: region.length - cut,
        color: region.color,
        notes: region.notes.filter((note) => note.start >= cut).map((note) => ({ ...note, id: uid("note"), start: note.start - cut })),
        audio: region.audio ? { ...region.audio, offset: region.audio.offset + cut / PPQ * (60 / this.project.tempo) } : null,
      });
      region.length = cut;
      region.notes = region.notes.filter((note) => note.start < cut);
      track.regions.push(right);
    });
  }

  private duplicateRegion(): void {
    const found = findRegion(this.project, this.selectedRegionId);
    if (!found) return;
    this.commit(() => {
      const copy = structuredClone(found.region);
      copy.id = uid("reg");
      copy.start += found.region.length * found.region.loopCount;
      copy.notes = copy.notes.map((note) => ({ ...note, id: uid("note") }));
      found.track.regions.push(copy);
      this.selectedRegionId = copy.id;
    });
  }

  private deleteRegion(): void {
    const found = findRegion(this.project, this.selectedRegionId);
    if (!found) return;
    this.commit(() => {
      found.track.regions = found.track.regions.filter((region) => region.id !== found.region.id);
      this.selectedRegionId = found.track.regions[0]?.id ?? null;
    });
  }

  private generateDrums(): void {
    let track = this.track();
    this.commit(() => {
      if (!track || !isDrumKind(track.instrument)) {
        track = createTrack("instrument", this.project.tracks.length, "drums");
        track.name = this.locale === "ru" ? "Барабаны" : "Drums";
        track.presetId = "kit-studio";
        this.project.tracks.push(track);
        this.selectedTrackId = track.id;
      }
      const notes = generateDrumPart({
        style: this.drumStyle,
        complexity: this.drumComplexity,
        loudness: this.drumLoudness,
        bars: 4,
        beatsPerBar: this.project.beatsPerBar,
      });
      const region = createRegion({ name: "Groove", start: 0, length: ticksPerBar() * 4, notes, color: track.color });
      track.regions.push(region);
      this.selectedRegionId = region.id;
      this.tab = "piano";
    });
  }

  private commitPerformance(): void {
    if (this.performanceLog.length === 0) return;
    this.commit(() => {
      for (const item of this.performanceLog) {
        const track = findTrack(this.project, item.trackId);
        if (!track) continue;
        const copy = structuredClone(item.region);
        copy.id = uid("reg");
        copy.start = Math.max(0, Math.round(item.start));
        track.regions.push(copy);
      }
      this.performanceLog = [];
    });
  }

  private async scanVst(): Promise<void> {
    this.vstNote = this.tr("vstScanning");
    this.render();
    try {
      if (!(await host.vstAvailable())) {
        this.vstPlugins = [];
        this.vstNote = this.tr("vstHostMissing");
      } else {
        this.vstPlugins = JSON.parse(await host.vstScan()) as VstScanItem[];
        this.vstNote = this.vstPlugins.length ? `${this.tr("vstFound")}: ${this.vstPlugins.length}` : this.tr("vstNone");
      }
    } catch (error) {
      this.vstPlugins = [];
      this.vstNote = error instanceof Error ? error.message : String(error);
    }
    this.render();
  }

  private async readParams(plugin: VstScanItem): Promise<VstParamInfo[]> {
    return JSON.parse(await host.vstParams({ path: plugin.path, classId: plugin.classId })) as VstParamInfo[];
  }

  private async assignVst(index: number): Promise<void> {
    const plugin = this.vstPlugins[index];
    if (!plugin) return;
    try {
      const params = await this.readParams(plugin);
      const ref = pluginRef(plugin, params);
      if (plugin.instrument) {
        let track = this.track();
        this.commit(() => {
          if (!track || track.type !== "instrument") {
            track = createTrack("instrument", this.project.tracks.length, "synth");
            this.project.tracks.push(track);
            this.selectedTrackId = track.id;
          }
          track.vst = ref;
          track.name = plugin.name;
          if (track.regions.length === 0) {
            const region = createRegion({ name: plugin.name, start: 0, length: ticksPerBar() * 4, notes: [createNote(60, 0, PPQ, 100)], color: track.color });
            track.regions.push(region);
            this.selectedRegionId = region.id;
          }
        });
        if (track) this.vstParams.set(track.id, params);
      } else {
        const track = this.track();
        if (!track || track.inserts.length >= 8) return;
        const slotId = uid("fx");
        this.commit(() => {
          track.inserts.push({ id: slotId, type: "vst", enabled: true, params: {}, vst: ref });
        });
        this.vstParams.set(slotId, params);
      }
      this.status = plugin.name;
      this.render();
    } catch (error) {
      this.status = error instanceof Error ? error.message : String(error);
      this.render();
    }
  }

  private bindVstControls(): void {
    this.root.querySelectorAll<HTMLInputElement>("[data-vst-param]").forEach((el) => {
      el.addEventListener("change", () => {
        const track = this.track();
        if (!track) return;
        const id = el.dataset.vstParam ?? "";
        const insertId = el.dataset.vstInsert;
        this.commit(() => {
          if (insertId) {
            const slot = track.inserts.find((item) => item.id === insertId);
            if (slot?.vst) slot.vst.params[id] = Number(el.value);
          } else if (track.vst) track.vst.params[id] = Number(el.value);
        });
      });
    });
    this.root.querySelectorAll<HTMLElement>("[data-plugin-window]").forEach((el) => {
      el.addEventListener("click", () => void this.openPluginWindow(el.dataset.pluginWindow));
    });
    this.root.querySelectorAll<HTMLElement>("[data-clear-insert]").forEach((el) => {
      el.addEventListener("click", () => {
        const track = this.track();
        if (!track) return;
        this.commit(() => { track.inserts = track.inserts.filter((slot) => slot.id !== el.dataset.clearInsert); });
      });
    });
  }

  private liveRegionsFor(track: Track): Region[] {
    const cellId = this.liveOn.get(track.id);
    const cell = track.liveCells.find((item) => item.id === cellId);
    return cell?.region ? [{ ...cell.region, start: 0, loopCount: 64 }] : [];
  }

  private async prepareVst(): Promise<void> {
    if (!projectUsesVst(this.project)) {
      engine.clearVstRenders();
      this.vstReady = true;
      return;
    }
    if (this.vstReady) return;
    if (!(await host.vstAvailable())) throw new Error(this.tr("vstHostMissing"));
    this.status = this.tr("vstRendering");
    this.render();
    const renders = new Map<string, string>();
    for (const track of this.project.tracks) {
      if (!trackUsesVst(track)) continue;
      const wav = await renderVstTrack(
        this.project,
        track,
        (seconds, sampleRate) => engine.renderTrackDry(this.project, track, seconds, sampleRate),
        this.liveRegionsFor(track),
      );
      renders.set(track.id, bytesToBase64(wav));
    }
    engine.setVstRenders(renders);
    await engine.sync(this.project);
    this.vstReady = true;
    this.status = "";
  }

  private async preview(track: Track, pitch: number, velocity = 100): Promise<void> {
    await engine.ensure();
    if (!track.vst) {
      engine.previewNote(track, pitch, velocity);
      return;
    }
    try {
      const wav = await renderVstNote(track.vst, pitch, velocity, this.project.engine.sampleRate);
      if (!this.vstReady) await engine.sync(this.project);
      await engine.playPreviewWav(track, bytesToBase64(wav));
    } catch (error) {
      this.status = error instanceof Error ? error.message : String(error);
      this.render();
    }
  }

  private async refreshAsio(): Promise<void> {
    if (!(await host.asioAvailable())) {
      this.asioNote = this.tr("asioMissing");
      this.render();
      return;
    }
    try {
      const listed = JSON.parse(await host.asioList()) as { name: string }[];
      this.asioDrivers = listed.map((item) => item.name);
      if (!this.asioDrivers.includes(this.asioDriver)) this.asioDriver = this.asioDrivers[0] ?? "";
      this.asioNote = this.asioDrivers.length ? this.tr("asioHint") : this.tr("asioNone");
    } catch (error) {
      this.asioNote = error instanceof Error ? error.message : String(error);
    }
    this.render();
  }

  private async openAsioPanel(): Promise<void> {
    if (!this.asioDriver) {
      this.status = this.tr("asioNone");
      this.render();
      return;
    }
    try {
      await host.asioPanel(this.asioDriver);
    } catch (error) {
      this.status = error instanceof Error ? error.message : String(error);
      this.render();
    }
  }

  private async openPluginWindow(insertId?: string): Promise<void> {
    const track = this.track();
    const slot = insertId ? track?.inserts.find((item) => item.id === insertId) : undefined;
    const plugin = slot?.vst ?? track?.vst;
    if (!plugin) return;
    this.status = this.tr("pluginWindowOpen");
    this.render();
    try {
      const result = JSON.parse(await host.vstEditor({
        path: plugin.path,
        classId: plugin.classId,
        name: plugin.name,
        params: plugin.params,
      })) as { params: { id: number; value: number }[] };
      this.commit(() => {
        for (const param of result.params) plugin.params[String(param.id)] = param.value;
      });
      const key = slot?.id ?? track?.id;
      const known = key ? this.vstParams.get(key) : undefined;
      if (key && known) {
        this.vstParams.set(key, known.map((param) => ({ ...param, value: plugin.params[String(param.id)] ?? param.value })));
      }
      this.status = plugin.name;
    } catch (error) {
      this.status = error instanceof Error ? error.message : String(error);
    }
    this.render();
  }

  private async stopPlayback(): Promise<void> {
    this.asioSession += 1;
    if (this.audioOut === "asio") await host.asioStop();
    engine.setOutputMuted(false);
    engine.stop();
    this.playing = false;
  }

  private async togglePlay(): Promise<void> {
    await engine.ensure();
    if (this.playing) {
      await this.stopPlayback();
      this.render();
      return;
    }
    engine.setMetronome(this.metronome);
    try {
      await this.prepareVst();
    } catch (error) {
      this.status = error instanceof Error ? error.message : String(error);
      this.render();
      return;
    }
    if (this.audioOut === "asio") {
      if (!(await host.asioAvailable())) {
        this.status = this.tr("asioMissing");
        this.render();
        return;
      }
      if (!this.asioDriver) {
        this.status = this.tr("asioNone");
        this.render();
        return;
      }
      this.status = this.tr("asioPreparing");
      this.render();
      try {
        const wav = await engine.bounce(this.project);
        const session = ++this.asioSession;
        const start = ticksToSeconds(this.position, this.project.tempo);
        engine.setOutputMuted(true);
        await engine.play(this.project, this.position);
        this.playing = true;
        this.status = this.tr("asioPlaying");
        this.render();
        void host.asioPlay({
          driver: this.asioDriver,
          wav,
          start,
          loop: this.project.cycle.enabled,
        }).then(() => {
          if (this.asioSession !== session) return;
          void this.stopPlayback().then(() => this.render());
        }).catch((error: unknown) => {
          if (this.asioSession !== session) return;
          this.status = error instanceof Error ? error.message : String(error);
          void this.stopPlayback().then(() => this.render());
        });
      } catch (error) {
        engine.setOutputMuted(false);
        this.status = error instanceof Error ? error.message : String(error);
        this.render();
      }
      return;
    }
    engine.setOutputMuted(false);
    await engine.play(this.project, this.position);
    this.playing = true;
    this.render();
  }

  private async toggleRecord(): Promise<void> {
    if (this.recording) {
      this.recording = false;
      const armed = this.project.tracks.find((track) => track.arm && track.type === "audio");
      if (armed && this.asioRecording) {
        this.asioRecording = false;
        const bytes = await host.asioRecordStop();
        if (bytes.byteLength > 44) {
          const pcm = decodeWav(bytes);
          const recorded = {
            wavBase64: bytesToBase64(bytes),
            sampleRate: pcm.sampleRate,
            duration: (pcm.samples[0]?.length ?? 0) / pcm.sampleRate,
          };
          this.commit(() => {
            const length = Math.max(PPQ, secondsToTicks(recorded.duration, this.project.tempo));
            const region = createRegion({
              name: "Take",
              start: engine.getRecordStartTick(),
              length,
              color: armed.color,
              audio: {
                name: "Take",
                sampleRate: recorded.sampleRate,
                channels: 2,
                wavBase64: recorded.wavBase64,
                offset: 0,
                fadeIn: 0.01,
                fadeOut: 0.02,
                gain: 1,
              },
            });
            armed.regions.push(region);
            this.selectedRegionId = region.id;
          });
        }
      } else if (armed) {
        const recorded = await engine.stopAudioRecord();
        if (recorded) {
          this.commit(() => {
            const length = Math.max(PPQ, secondsToTicks(recorded.duration, this.project.tempo));
            const region = createRegion({
              name: "Take",
              start: engine.getRecordStartTick(),
              length,
              color: armed.color,
              audio: {
                name: "Take",
                sampleRate: recorded.sampleRate,
                channels: 2,
                wavBase64: recorded.wavBase64,
                offset: 0,
                fadeIn: 0.01,
                fadeOut: 0.02,
                gain: 1,
              },
            });
            armed.regions.push(region);
            this.selectedRegionId = region.id;
          });
        }
      }
      this.render();
      return;
    }
    const armedAudio = this.project.tracks.find((track) => track.arm && track.type === "audio");
    const armedMidi = this.project.tracks.find((track) => track.arm && track.type === "instrument") ?? this.track();
    if (armedMidi && armedMidi.type === "instrument" && !armedMidi.arm) armedMidi.arm = true;
    try {
      if (armedAudio && this.audioOut === "asio") {
        engine.markRecordStart(this.position);
        await host.asioRecordStart(this.asioDriver);
        this.asioRecording = true;
      } else if (armedAudio) await engine.startAudioRecord();
    } catch {
      this.status = this.audioOut === "asio" ? this.tr("asioMissing") : this.tr("micDenied");
    }
    if (this.countIn) {
      this.metronome = true;
      engine.setMetronome(true);
    }
    if (!this.playing) await this.togglePlay();
    this.recording = true;
    this.render();
  }

  private async importFile(): Promise<void> {
    const file = await host.pickFile(".wav,.mid,.midi,audio/wav,audio/midi");
    if (!file) return;
    if (file.name.toLowerCase().endsWith(".mid") || file.name.toLowerCase().endsWith(".midi")) {
      const parsed = parseMidi(file.bytes);
      this.commit(() => {
        this.project.tempo = parsed.tempo;
        const track = createTrack("instrument", this.project.tracks.length, "synth");
        track.name = file.name;
        const end = parsed.notes.reduce((max, note) => Math.max(max, note.start + note.length), ticksPerBar());
        const region = createRegion({ name: file.name, start: 0, length: end, notes: parsed.notes, color: track.color });
        track.regions.push(region);
        this.project.tracks.push(track);
        this.selectedTrackId = track.id;
        this.selectedRegionId = region.id;
      });
    } else {
      const pcm = decodeWav(file.bytes);
      const wav = file.bytes;
      this.commit(() => {
        const track = createTrack("audio", this.project.tracks.length);
        track.name = file.name;
        const duration = (pcm.samples[0]?.length ?? 0) / pcm.sampleRate;
        const region = createRegion({
          name: file.name,
          start: 0,
          length: Math.max(PPQ, secondsToTicks(duration, this.project.tempo)),
          color: track.color,
          audio: {
            name: file.name,
            sampleRate: pcm.sampleRate,
            channels: pcm.channels,
            wavBase64: bytesToBase64(wav),
            offset: 0,
            fadeIn: 0,
            fadeOut: 0,
            gain: 1,
          },
        });
        track.regions.push(region);
        this.project.tracks.push(track);
        this.selectedTrackId = track.id;
        this.selectedRegionId = region.id;
      });
    }
    this.status = this.tr("imported");
    this.render();
  }

  private async exportWav(): Promise<void> {
    try {
      await this.prepareVst();
    } catch (error) {
      this.status = error instanceof Error ? error.message : String(error);
      this.render();
      return;
    }
    const bytes = await engine.bounce(this.project);
    await host.saveBytes(`${this.project.name || "mix"}.wav`, bytes, "audio/wav");
    this.status = this.tr("exported");
    this.render();
  }

  private async exportMidi(): Promise<void> {
    const notes: NoteEvent[] = [];
    for (const track of this.project.tracks) {
      for (const region of track.regions) {
        for (const note of region.notes) notes.push({ ...note, start: note.start + region.start });
      }
    }
    await host.saveBytes(`${this.project.name || "song"}.mid`, encodeMidi(notes, this.project.tempo), "audio/midi");
  }

  private generatePart(): void {
    const track = this.track();
    if (!track || track.type !== "instrument") return;
    this.commit(() => {
      const bass = track.instrument === "bass" || track.instrument === "monobass" || track.presetId === "bass-round";
      const notes = bass ? generateBassPart(4) : generateChordPart(4);
      const region = this.region() ?? createRegion({ name: track.name, start: 0, length: ticksPerBar() * 4, color: track.color });
      region.notes = notes;
      region.length = ticksPerBar() * 4;
      if (!track.regions.includes(region)) track.regions.push(region);
      this.selectedRegionId = region.id;
    });
  }

  private async loadSample(): Promise<void> {
    const track = this.track();
    const file = await host.pickFile(".wav,audio/wav");
    if (!track || !file) return;
    this.commit(() => {
      if (!needsSample(track.instrument)) track.instrument = "sampler";
      track.samplerWav = bytesToBase64(file.bytes);
    });
  }

  private bindKeys(): void {
    window.addEventListener("keydown", (event) => {
      const target = event.target as HTMLElement;
      if (target.tagName === "INPUT" || target.tagName === "SELECT" || target.tagName === "TEXTAREA") return;
      if (event.code === "Space") { event.preventDefault(); void this.togglePlay(); }
      else if (event.key === "r" || event.key === "R" || event.key === "к" || event.key === "К") void this.toggleRecord();
      else if (event.key === "x" || event.key === "X" || event.key === "ч" || event.key === "Ч") { this.tab = "mixer"; this.render(); }
      else if (event.key === "p" || event.key === "P" || event.key === "з" || event.key === "З") { this.tab = "piano"; this.render(); }
      else if (event.key === "c" || event.key === "C" || event.key === "с" || event.key === "С") { this.project.cycle.enabled = !this.project.cycle.enabled; this.render(); }
      else if (event.key === "k" || event.key === "K" || event.key === "л" || event.key === "Л") { this.metronome = !this.metronome; engine.setMetronome(this.metronome); this.render(); }
      else if (event.key === "m" || event.key === "M") { const track = this.track(); if (track) this.commit(() => { track.mute = !track.mute; }); }
      else if (event.key === "s" && !event.ctrlKey && !event.metaKey) { const track = this.track(); if (track) this.commit(() => { track.solo = !track.solo; }); }
      else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") { event.preventDefault(); void this.onAction(event.shiftKey ? "redo" : "undo"); }
      else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") { event.preventDefault(); void this.onAction("save"); }
      else if (event.key === "Delete" || event.key === "Backspace") this.deleteRegion();
      else if (KEYBOARD[event.key.toLowerCase()] != null && !event.repeat) this.noteOn(KEYBOARD[event.key.toLowerCase()], 100);
    });
    window.addEventListener("keyup", (event) => {
      const pitch = KEYBOARD[event.key.toLowerCase()];
      if (pitch != null) this.noteOff(pitch);
    });
  }

  private bindMidi(): void {
    if (!navigator.requestMIDIAccess) return;
    void navigator.requestMIDIAccess().then((access) => {
      access.inputs.forEach((input) => {
        input.onmidimessage = (event) => {
          const data = event.data;
          if (!data) return;
          const status = data[0] & 0xf0;
          if (status === 0x90 && data[2] > 0) this.noteOn(data[1], data[2]);
          if (status === 0x80 || (status === 0x90 && data[2] === 0)) this.noteOff(data[1]);
        };
      });
    }).catch(() => {
      /* MIDI is optional; recording still works from the computer keyboard. */
    });
  }

  private noteOn(pitch: number, velocity: number): void {
    const track = this.project.tracks.find((item) => item.arm && item.type === "instrument") ?? this.track();
    if (!track || track.type !== "instrument") return;
    void this.preview(track, pitch, velocity);
    if (this.recording) this.held.set(pitch, { pitch, startTick: this.position, velocity });
  }

  private noteOff(pitch: number): void {
    const held = this.held.get(pitch);
    if (!held || !this.recording) return;
    this.held.delete(pitch);
    const track = this.project.tracks.find((item) => item.arm && item.type === "instrument");
    if (!track) return;
    let region = track.regions.find((item) => this.position >= item.start && this.position <= item.start + item.length) ?? track.regions[track.regions.length - 1];
    if (!region) {
      region = createRegion({ name: "MIDI", start: Math.floor(held.startTick / ticksPerBar()) * ticksPerBar(), length: ticksPerBar() * 4, color: track.color });
      track.regions.push(region);
    }
    let start = held.startTick - region.start;
    let length = Math.max(GRID.sixteenth, this.position - held.startTick);
    if (this.project.cycle.enabled) {
      const cycleLen = this.project.cycle.end - this.project.cycle.start;
      start = ((held.startTick - this.project.cycle.start) % cycleLen + cycleLen) % cycleLen;
      region.start = this.project.cycle.start;
      region.length = cycleLen;
    }
    region.notes.push(createNote(pitch, Math.max(0, start), length, held.velocity));
    this.selectedRegionId = region.id;
    void engine.sync(this.project);
    this.drawPiano();
  }

  private sizeCanvas(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
    const width = Math.max(1, Math.floor(canvas.clientWidth * devicePixelRatio));
    const height = Math.max(1, Math.floor(canvas.clientHeight * devicePixelRatio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
    return ctx;
  }

  private drawTimeline(): void {
    const duration = Math.max(projectDuration(this.project), ticksPerBar() * 8);
    const paint = (canvas: HTMLCanvasElement, track?: Track) => {
      const ctx = this.sizeCanvas(canvas);
      if (!ctx) return;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      ctx.clearRect(0, 0, width, height);
      const bars = duration / ticksPerBar(this.project.beatsPerBar);
      ctx.strokeStyle = "#2a3140";
      for (let bar = 0; bar <= bars; bar++) {
        const x = (bar / bars) * width;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
        if (!track) {
          ctx.fillStyle = "#9aa3b2";
          ctx.font = "11px sans-serif";
          ctx.fillText(String(bar + 1), x + 4, 16);
        }
      }
      if (!track) {
        for (const marker of this.project.markers) {
          const x = (marker.start / duration) * width;
          ctx.fillStyle = "#e0a045";
          ctx.fillRect(x, 0, 2, height);
          ctx.fillText(marker.name, x + 4, 16);
        }
      }
      if (this.project.cycle.enabled) {
        const x1 = (this.project.cycle.start / duration) * width;
        const x2 = (this.project.cycle.end / duration) * width;
        ctx.fillStyle = "rgba(224,160,69,0.12)";
        ctx.fillRect(x1, 0, x2 - x1, height);
      }
      if (track) {
        for (const region of track.regions) {
          const x = (region.start / duration) * width;
          const w = ((region.length * region.loopCount) / duration) * width;
          ctx.fillStyle = region.id === this.selectedRegionId ? "#f0c27a" : track.color;
          ctx.globalAlpha = 0.9;
          ctx.fillRect(x + 1, 10, Math.max(4, w - 2), height - 20);
          ctx.globalAlpha = 1;
          ctx.fillStyle = "#101216";
          ctx.font = "12px sans-serif";
          ctx.fillText(region.name, x + 6, height / 2 + 4);
        }
      }
      const playX = (this.position / duration) * width;
      ctx.strokeStyle = "#f2f2f2";
      ctx.beginPath();
      ctx.moveTo(playX, 0);
      ctx.lineTo(playX, height);
      ctx.stroke();
    };
    const ruler = this.root.querySelector<HTMLCanvasElement>("[data-ruler]");
    if (ruler) paint(ruler);
    this.root.querySelectorAll<HTMLCanvasElement>("[data-lane]").forEach((canvas) => {
      paint(canvas, findTrack(this.project, canvas.dataset.lane ?? null));
    });
  }

  private drawPiano(): void {
    const canvas = this.root.querySelector<HTMLCanvasElement>("[data-piano]");
    const region = this.region();
    const ctx = canvas ? this.sizeCanvas(canvas) : null;
    if (!canvas || !ctx || !region) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    ctx.clearRect(0, 0, width, height);
    const rows = 60;
    const topPitch = 84;
    for (let i = 0; i < rows; i++) {
      const y = (i / rows) * height;
      const pitch = topPitch - i;
      ctx.fillStyle = [1, 3, 6, 8, 10].includes(pitch % 12) ? "#171b22" : "#1e2430";
      ctx.fillRect(0, y, width, height / rows);
      if (pitch % 12 === 0) {
        ctx.fillStyle = "#8b93a3";
        ctx.font = "10px sans-serif";
        ctx.fillText(`C${Math.floor(pitch / 12) - 1}`, 4, y + 10);
      }
    }
    for (const note of region.notes) {
      const row = topPitch - note.pitch;
      if (row < 0 || row >= rows) continue;
      const x = 36 + (note.start / region.length) * (width - 36);
      const w = Math.max(4, (note.length / region.length) * (width - 36));
      const y = (row / rows) * height + 1;
      ctx.fillStyle = `rgba(224,160,69,${0.45 + note.velocity / 255})`;
      ctx.fillRect(x, y, w, Math.max(3, height / rows - 2));
    }
    const scrollKey = `${this.selectedRegionId}:${region.notes.length}`;
    if (region.notes.length > 0 && this.pianoScrollKey !== scrollKey) {
      this.pianoScrollKey = scrollKey;
      const pitches = region.notes.map((note) => note.pitch).sort((a, b) => a - b);
      const median = pitches[Math.floor(pitches.length / 2)];
      const row = topPitch - median;
      const body = canvas.parentElement;
      if (body) body.scrollTop = Math.max(0, (row / rows) * canvas.clientHeight - body.clientHeight / 2);
    }
  }

  private drawWave(): void {
    const canvas = this.root.querySelector<HTMLCanvasElement>("[data-wave]");
    const region = this.region();
    const ctx = canvas ? this.sizeCanvas(canvas) : null;
    if (!canvas || !ctx) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "#141820";
    ctx.fillRect(0, 0, width, height);
    if (!region?.audio) {
      ctx.fillStyle = "#9aa3b2";
      ctx.fillText(this.tr("noSelection"), 12, 24);
      return;
    }
    const pcm = decodeWav(base64ToBytes(region.audio.wavBase64));
    const data = pcm.samples[0];
    ctx.strokeStyle = "#7eb6ff";
    ctx.beginPath();
    for (let x = 0; x < width; x++) {
      const index = Math.floor((x / width) * data.length);
      const sample = data[index] ?? 0;
      const y = height / 2 - sample * (height / 2 - 8);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  private drawAuto(): void {
    const canvas = this.root.querySelector<HTMLCanvasElement>("[data-auto]");
    const track = this.track();
    const ctx = canvas ? this.sizeCanvas(canvas) : null;
    if (!canvas || !ctx || !track) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    ctx.clearRect(0, 0, width, height);
    const duration = Math.max(projectDuration(this.project), ticksPerBar() * 8);
    ctx.strokeStyle = "#e0a045";
    ctx.beginPath();
    track.automationVolume.forEach((point, index) => {
      const x = (point.tick / duration) * width;
      const y = height - (point.value / 1.4) * height;
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
      ctx.fillStyle = "#ffe7bf";
      ctx.fillRect(x - 3, y - 3, 6, 6);
    });
    ctx.stroke();
  }

  private drawMeters(): void {
    const meters = engine.meters();
    this.root.querySelectorAll<HTMLElement>("[data-meter]").forEach((el) => {
      const span = el.querySelector("span");
      if (span) span.style.width = `${Math.round((meters.tracks[el.dataset.meter ?? ""] ?? 0) * 100)}%`;
    });
    this.root.querySelectorAll<HTMLElement>("[data-meter-aux]").forEach((el) => {
      const span = el.querySelector("span");
      if (span) span.style.width = `${Math.round((meters.auxes[el.dataset.meterAux ?? ""] ?? 0) * 100)}%`;
    });
    const master = this.root.querySelector<HTMLElement>("[data-meter-master] span");
    if (master) master.style.width = `${Math.round(meters.master * 100)}%`;
  }

  private generateSession(): void {
    const track = this.track();
    if (!track || track.type !== "instrument") return;
    this.commit(() => {
      const notes = generateSessionPart({
        role: this.sessionRole,
        style: this.drumStyle,
        complexity: this.drumComplexity,
        intensity: this.sessionIntensity,
        bars: 4,
        chords: this.project.chords,
        beatsPerBar: this.project.beatsPerBar,
      });
      const region = this.region() ?? createRegion({ name: this.tr("session"), start: 0, length: ticksPerBar() * 4, color: track.color });
      region.notes = notes;
      region.length = ticksPerBar() * 4;
      if (!track.regions.includes(region)) track.regions.push(region);
      this.selectedRegionId = region.id;
    });
  }

  private addChord(): void {
    this.commit(() => {
      const last = this.project.chords[this.project.chords.length - 1];
      const start = last ? last.start + last.length : 0;
      this.project.chords.push({ id: uid("chd"), start, length: ticksPerBar(this.project.beatsPerBar), root: this.project.keyRoot, quality: this.project.keyMode === "minor" ? "min" : "maj" });
    });
  }

  private addMarker(): void {
    this.commit(() => {
      this.project.markers.push({ id: uid("mrk"), start: this.position, name: `${this.tr("markers")} ${this.project.markers.length + 1}` });
    });
  }

  private tapTempo(): void {
    const now = performance.now();
    this.tapTimes = this.tapTimes.filter((time) => now - time < 2000).concat(now);
    if (this.tapTimes.length < 2) return;
    const gaps = this.tapTimes.slice(1).map((time, index) => time - this.tapTimes[index]);
    const average = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
    this.commit(() => { this.project.tempo = Math.max(40, Math.min(220, Math.round(60000 / average))); });
  }

  private humanize(): void {
    const region = this.region();
    if (!region) return;
    this.commit(() => {
      region.notes = region.notes.map((note) => ({
        ...note,
        start: Math.max(0, note.start + Math.round((Math.random() - 0.5) * 18)),
        velocity: Math.max(1, Math.min(127, note.velocity + Math.round((Math.random() - 0.5) * 12))),
      }));
    });
  }

  private toggleMidiFx(kind: "chord" | "arp"): void {
    const track = this.track();
    if (!track) return;
    this.commit(() => {
      const fx = track.midiFx ?? { transpose: 0, chord: false, arp: false, arpRate: 120, arpOctaves: 1 };
      track.midiFx = { ...fx, [kind]: !fx[kind] };
    });
  }

  private async bounceTrack(): Promise<void> {
    const track = this.track();
    if (!track) return;
    this.status = this.tr("bounce");
    this.render();
    const wavBase64 = await engine.bounceTrack(this.project, track.id);
    this.commit(() => {
      const audio = createTrack("audio", this.project.tracks.length, "sampler");
      audio.name = `${track.name} bounce`;
      audio.regions.push(createRegion({
        name: audio.name,
        start: 0,
        length: projectDuration(this.project),
        color: audio.color,
        audio: { name: audio.name, sampleRate: 44100, channels: 2, wavBase64, offset: 0, fadeIn: 0, fadeOut: 0, gain: 1 },
      }));
      this.project.tracks.push(audio);
      this.selectedTrackId = audio.id;
      this.selectedRegionId = audio.regions[0]?.id ?? null;
    });
  }

  private drawScore(): void {
    const canvas = this.root.querySelector<HTMLCanvasElement>("[data-score]");
    const region = this.region();
    const ctx = canvas ? this.sizeCanvas(canvas) : null;
    if (!canvas || !ctx || !region) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    ctx.clearRect(0, 0, width, height);
    ctx.strokeStyle = "#8b93a3";
    for (let line = 0; line < 5; line++) {
      const y = 48 + line * 12;
      ctx.beginPath();
      ctx.moveTo(16, y);
      ctx.lineTo(width - 16, y);
      ctx.stroke();
    }
    for (const note of region.notes) {
      const x = 36 + (note.start / Math.max(1, region.length)) * (width - 52);
      const y = 96 - (note.pitch - 60) * 3;
      ctx.fillStyle = "#e0a045";
      ctx.beginPath();
      ctx.ellipse(x, y, 5, 4, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
