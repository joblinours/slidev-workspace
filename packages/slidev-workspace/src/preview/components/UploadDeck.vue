<template>
  <div
    class="fixed inset-0 z-50 flex items-center justify-center"
    @keydown.esc="close"
  >
    <div class="absolute inset-0 bg-black/50" @click="close" />

    <div
      class="relative bg-background rounded-xl shadow-xl border border-border p-6 w-full max-w-lg mx-4 max-h-[90vh] overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-deck-title"
    >
      <div class="flex items-center justify-between mb-4">
        <h2 id="upload-deck-title" class="text-base font-semibold">
          Importer un deck (.zip)
        </h2>
        <button
          type="button"
          class="p-1.5 rounded-lg hover:bg-accent transition-colors text-muted-foreground"
          :disabled="phase === 'uploading'"
          @click="close"
        >
          <X class="h-4 w-4" />
        </button>
      </div>

      <!-- ── Step 1: pick the file ─────────────────────────────────────── -->
      <template
        v-if="phase === 'idle' || phase === 'uploading' || phase === 'invalid'"
      >
        <label
          class="flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-8 text-center cursor-pointer transition-colors"
          :class="
            dragging
              ? 'border-primary bg-primary/5'
              : 'border-border hover:bg-accent/50'
          "
          @dragover.prevent="dragging = true"
          @dragleave.prevent="dragging = false"
          @drop.prevent="onDrop"
        >
          <FileArchive class="h-8 w-8 text-muted-foreground" />
          <span v-if="file" class="text-sm font-medium">
            {{ file.name }}
            <span class="text-muted-foreground font-normal"
              >({{ formatSize(file.size) }})</span
            >
          </span>
          <span v-else class="text-sm text-muted-foreground">
            Glissez un fichier .zip ici ou cliquez pour choisir
          </span>
          <input
            type="file"
            accept=".zip,application/zip"
            class="sr-only"
            @change="onFileChange"
          />
        </label>

        <div class="mt-4">
          <label for="deck-name" class="text-xs text-muted-foreground"
            >Nom du deck (URL :
            <code>{{ baseUrl }}{{ deckName || "…" }}/</code>)</label
          >
          <input
            id="deck-name"
            v-model="deckName"
            type="text"
            placeholder="mon-deck"
            class="mt-1 w-full h-9 rounded-lg border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            @blur="deckName = normalizeName(deckName)"
          />
        </div>

        <details class="mt-4 text-xs text-muted-foreground">
          <summary class="cursor-pointer select-none">
            Contenu attendu (template Couche 8)
          </summary>
          <ul class="mt-2 ml-4 list-disc space-y-0.5">
            <li>
              <code>slides.md</code>, <code>package.json</code> et
              <code>pnpm-lock.yaml</code> à la racine (ou dans un unique
              dossier)
            </li>
            <li>
              <code>@slidev/cli</code> en <code>52.14.2</code> et
              <code>@slidev/theme-seriph</code> en version exacte (jamais
              <code>latest</code>)
            </li>
            <li>
              script <code>build</code> : <code>slidev build slides.md</code>,
              pas de <code>postinstall</code>
            </li>
            <li>frontmatter avec <code>theme</code> et <code>title</code></li>
            <li>
              images dans <code>public/</code>, référencées en
              <code>/fichier.ext</code>
            </li>
          </ul>
        </details>
      </template>

      <!-- ── Step 2: build in progress / done / failed ──────────────────── -->
      <div v-else class="space-y-3">
        <div class="flex items-center gap-2 text-sm">
          <Loader2
            v-if="phase === 'building'"
            class="h-4 w-4 animate-spin text-primary"
          />
          <CheckCircle2
            v-else-if="phase === 'done'"
            class="h-4 w-4 text-green-600"
          />
          <XCircle v-else class="h-4 w-4 text-destructive" />
          <span v-if="phase === 'building'"
            >Deck importé, build en cours… (cela peut prendre quelques
            minutes)</span
          >
          <span v-else-if="phase === 'done'"
            >Deck « {{ deckName }} » disponible. Rechargement…</span
          >
          <span v-else>Le build du deck a échoué.</span>
        </div>
        <pre
          v-if="log.length"
          class="max-h-48 overflow-auto rounded-lg bg-muted p-2 text-[10px] leading-snug whitespace-pre-wrap"
          >{{ log.join("\n") }}</pre
        >
      </div>

      <!-- Validation errors / warnings -->
      <div
        v-if="errors.length"
        class="mt-4 rounded-lg border border-destructive/30 bg-destructive/5 p-3"
      >
        <p class="text-xs font-semibold text-destructive mb-1">
          Archive refusée :
        </p>
        <ul class="ml-4 list-disc space-y-0.5 text-xs text-destructive">
          <li v-for="err in errors" :key="err">{{ err }}</li>
        </ul>
      </div>
      <div
        v-if="warnings.length"
        class="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3"
      >
        <p
          class="text-xs font-semibold text-amber-700 dark:text-amber-400 mb-1"
        >
          Avertissements :
        </p>
        <ul
          class="ml-4 list-disc space-y-0.5 text-xs text-amber-700 dark:text-amber-400"
        >
          <li v-for="w in warnings" :key="w">{{ w }}</li>
        </ul>
      </div>

      <!-- Footer -->
      <div class="flex justify-end gap-2 mt-5">
        <button
          type="button"
          class="px-4 py-2 rounded-lg border border-border text-sm hover:bg-accent transition-colors"
          :disabled="phase === 'uploading'"
          @click="close"
        >
          {{
            phase === "building" || phase === "failed" ? "Fermer" : "Annuler"
          }}
        </button>
        <button
          v-if="
            phase === 'idle' || phase === 'uploading' || phase === 'invalid'
          "
          type="button"
          :disabled="!file || !deckName || phase === 'uploading'"
          class="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          @click="upload"
        >
          <Loader2 v-if="phase === 'uploading'" class="h-4 w-4 animate-spin" />
          <Upload v-else class="h-4 w-4" />
          {{ phase === "uploading" ? "Envoi…" : "Importer" }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onBeforeUnmount } from "vue";
import {
  X,
  Upload,
  Loader2,
  FileArchive,
  CheckCircle2,
  XCircle,
} from "lucide-vue-next";

const MAX_ZIP_BYTES = 100 * 1024 * 1024;

const emit = defineEmits<{ close: []; imported: [] }>();

type Phase = "idle" | "uploading" | "invalid" | "building" | "done" | "failed";

const baseUrl = import.meta.env.BASE_URL;
const apiBase = `${baseUrl}api/slides`;

const phase = ref<Phase>("idle");
const file = ref<File | null>(null);
const deckName = ref("");
const dragging = ref(false);
const errors = ref<string[]>([]);
const warnings = ref<string[]>([]);
const log = ref<string[]>([]);
let pollTimer: ReturnType<typeof setTimeout> | null = null;

/** Same normalisation as the server (normalizeDeckName in deckImport.ts). */
function normalizeName(raw: string): string {
  return raw
    .replace(/\.zip$/i, "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 64);
}

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} Ko`;
  return `${(bytes / 1024 / 1024).toFixed(1)} Mo`;
}

function selectFile(selected: File | undefined | null) {
  errors.value = [];
  warnings.value = [];
  phase.value = "idle";
  if (!selected) return;
  if (!/\.zip$/i.test(selected.name)) {
    errors.value = ["Le fichier doit être une archive .zip."];
    return;
  }
  if (selected.size > MAX_ZIP_BYTES) {
    errors.value = ["Archive trop volumineuse (max 100 Mo)."];
    return;
  }
  file.value = selected;
  if (!deckName.value) deckName.value = normalizeName(selected.name);
}

function onFileChange(event: Event) {
  selectFile((event.target as HTMLInputElement).files?.[0]);
}

function onDrop(event: DragEvent) {
  dragging.value = false;
  selectFile(event.dataTransfer?.files?.[0]);
}

async function upload() {
  if (!file.value) return;
  deckName.value = normalizeName(deckName.value);
  if (!deckName.value) {
    errors.value = ["Nom de deck invalide."];
    return;
  }

  phase.value = "uploading";
  errors.value = [];
  warnings.value = [];

  try {
    const res = await fetch(
      `${apiBase}/upload?name=${encodeURIComponent(deckName.value)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/zip" },
        body: file.value,
      },
    );
    const payload = (await res.json().catch(() => ({}))) as {
      errors?: string[];
      warnings?: string[];
    };
    warnings.value = payload.warnings ?? [];

    if (!res.ok) {
      errors.value = payload.errors?.length
        ? payload.errors
        : [`Erreur HTTP ${res.status}`];
      phase.value = "invalid";
      return;
    }

    phase.value = "building";
    pollStatus();
  } catch (err) {
    errors.value = [err instanceof Error ? err.message : "Erreur réseau"];
    phase.value = "invalid";
  }
}

async function pollStatus() {
  try {
    const res = await fetch(
      `${apiBase}/upload-status?name=${encodeURIComponent(deckName.value)}`,
    );
    const payload = (await res.json()) as { status: string; log?: string[] };
    log.value = payload.log ?? [];
    if (payload.status === "done") {
      phase.value = "done";
      emit("imported");
      return;
    }
    if (payload.status === "failed" || payload.status === "unknown") {
      phase.value = "failed";
      return;
    }
  } catch {
    // transient error → keep polling
  }
  pollTimer = setTimeout(pollStatus, 3000);
}

function close() {
  if (phase.value === "uploading") return;
  emit("close");
}

onBeforeUnmount(() => {
  if (pollTimer) clearTimeout(pollTimer);
});
</script>
