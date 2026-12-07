<template>
  <Card
    class="group hover:shadow-lg transition-all duration-200 cursor-pointer"
    @click="openSlide"
  >
    <div class="flex flex-row">
      <!-- Thumbnail -->
      <div
        class="relative overflow-hidden rounded-l-xl flex-shrink-0 bg-muted"
        style="width: 240px; height: 135px"
      >
        <iframe
          :src="`${url}#/1`"
          sandbox="allow-scripts allow-same-origin"
          loading="lazy"
          tabindex="-1"
          class="pointer-events-none border-0"
          style="
            width: 1280px;
            height: 720px;
            transform: scale(0.1875);
            transform-origin: top left;
          "
        />
      </div>

      <!-- Content -->
      <div class="flex flex-col flex-1 min-w-0 px-4 py-3 gap-1">
        <CardTitle
          class="text-base font-semibold line-clamp-1 group-hover:text-primary transition-colors"
        >
          {{ title }}
        </CardTitle>

        <CardDescription class="line-clamp-2 text-xs leading-snug">
          {{ description }}
        </CardDescription>

        <!-- Footer: meta + actions -->
        <div class="flex items-center justify-between mt-auto pt-1 gap-2">
          <div
            class="flex items-center gap-2 text-xs text-muted-foreground min-w-0 flex-wrap"
          >
            <span class="flex items-center gap-1 truncate">
              <User class="h-3 w-3 flex-shrink-0" />
              <span class="truncate">{{ author }}</span>
            </span>
            <span class="flex items-center gap-1 flex-shrink-0">
              <Calendar class="h-3 w-3" />
              {{ date }}
            </span>
            <span
              v-if="uploaded"
              class="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium bg-amber-500/15 text-amber-700 dark:text-amber-400 flex-shrink-0"
              title="Deck importé depuis l'interface (.zip)"
            >
              <Upload class="h-3 w-3" />
              Importé
            </span>
            <span
              v-for="tag in tags"
              :key="tag"
              class="inline-flex items-center rounded-full px-2 py-0.5 font-medium bg-primary/10 text-primary flex-shrink-0"
            >
              {{ tag }}
            </span>
          </div>

          <!-- Action buttons -->
          <div class="flex items-center gap-1 flex-shrink-0" @click.stop>
            <PopoverRoot @update:open="(open) => open && renderQr()">
              <PopoverTrigger as-child>
                <button
                  type="button"
                  class="inline-flex items-center gap-1 text-xs px-2 py-1 rounded-md border border-border hover:bg-accent transition-colors"
                  title="Mode présentateur"
                >
                  <Monitor class="h-3 w-3" />
                  Présenter
                  <ChevronDown class="h-2 w-2 opacity-60" />
                </button>
              </PopoverTrigger>
              <PopoverPortal>
                <PopoverContent
                  class="z-50 w-64 rounded-lg border border-border bg-background shadow-lg p-1.5 space-y-0.5"
                  :side-offset="4"
                  align="end"
                  @open-auto-focus.prevent
                >
                  <button
                    type="button"
                    class="w-full flex items-center gap-2 text-xs px-2 py-1.5 rounded-md hover:bg-accent transition-colors text-left"
                    @click="openPresenter"
                  >
                    <Monitor class="h-3 w-3 flex-shrink-0" />
                    Sur cet appareil (2 onglets)
                  </button>
                  <button
                    type="button"
                    class="w-full flex items-center gap-2 text-xs px-2 py-1.5 rounded-md hover:bg-accent transition-colors text-left"
                    @click="openDisplayOnly"
                  >
                    <Tablet class="h-3 w-3 flex-shrink-0" />
                    Affichage ici, présentateur sur un autre appareil
                  </button>
                  <div
                    v-if="!IS_DEVELOPMENT"
                    class="px-2 pt-2 pb-1 border-t border-border mt-1"
                  >
                    <p class="text-[10px] text-muted-foreground mb-1.5">
                      Scannez avec la tablette pour ouvrir le présentateur :
                    </p>
                    <img
                      v-if="qrDataUrl"
                      :src="qrDataUrl"
                      alt="QR code du mode présentateur"
                      class="w-32 h-32 mx-auto rounded bg-white p-1"
                    />
                    <div class="flex items-center gap-1 mt-1.5">
                      <code
                        class="flex-1 text-[10px] truncate bg-muted rounded px-1.5 py-0.5"
                        :title="absolutePresenterUrl"
                        >{{ absolutePresenterUrl }}</code
                      >
                      <button
                        type="button"
                        class="p-1 rounded hover:bg-accent transition-colors text-muted-foreground"
                        title="Copier le lien"
                        @click="copyPresenterUrl"
                      >
                        <Check v-if="copied" class="h-3 w-3 text-green-600" />
                        <Copy v-else class="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                </PopoverContent>
              </PopoverPortal>
            </PopoverRoot>

            <!-- Export dropdown (production only) -->
            <PopoverRoot v-if="!IS_DEVELOPMENT">
              <PopoverTrigger as-child>
                <button
                  type="button"
                  class="inline-flex items-center gap-1 text-xs px-2 py-1 rounded-md border border-border hover:bg-accent transition-colors"
                  :disabled="!!activeExport"
                  :title="
                    activeExport
                      ? 'Export en cours…'
                      : 'Exporter la présentation'
                  "
                >
                  <Loader2 v-if="activeExport" class="h-3 w-3 animate-spin" />
                  <FileDown v-else class="h-3 w-3" />
                  Export
                  <ChevronDown class="h-2 w-2 opacity-60" />
                </button>
              </PopoverTrigger>
              <PopoverPortal>
                <PopoverContent
                  class="z-50 w-56 rounded-lg border border-border bg-background shadow-lg p-1.5 space-y-0.5"
                  :side-offset="4"
                  align="end"
                  @open-auto-focus.prevent
                >
                  <!-- Light mode section -->
                  <p
                    class="px-2 py-1 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground"
                  >
                    ☀️ Light
                  </p>

                  <ExportRow
                    label="PDF"
                    :download-url="pdfUrl"
                    :is-loading="activeExport === 'pdf'"
                    icon-color="text-red-500"
                    @generate="triggerDownload('pdf')"
                    @download="downloadFile(pdfUrl!)"
                  />
                  <ExportRow
                    label="PPTX (éditable)"
                    :download-url="pptxUrl"
                    :is-loading="activeExport === 'pptx'"
                    icon-color="text-orange-500"
                    @generate="triggerDownload('pptx')"
                    @download="downloadFile(pptxUrl!)"
                  />

                  <!-- Dark mode section -->
                  <p
                    class="px-2 py-1 mt-1 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground"
                  >
                    🌙 Dark
                  </p>

                  <ExportRow
                    label="PDF (dark)"
                    :download-url="pdfDarkUrl"
                    :is-loading="activeExport === 'pdf-dark'"
                    icon-color="text-blue-500"
                    @generate="triggerDownload('pdf-dark')"
                    @download="downloadFile(pdfDarkUrl!)"
                  />
                  <ExportRow
                    label="PPTX (dark)"
                    :download-url="pptxDarkUrl"
                    :is-loading="activeExport === 'pptx-dark'"
                    icon-color="text-purple-500"
                    @generate="triggerDownload('pptx-dark')"
                    @download="downloadFile(pptxDarkUrl!)"
                  />

                  <!-- Interactive standalone HTML -->
                  <p
                    class="px-2 py-1 mt-1 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground"
                  >
                    🖱️ Interactif
                  </p>

                  <ExportRow
                    label="HTML interactif (hors-ligne)"
                    :download-url="null"
                    :is-loading="activeExport === 'html'"
                    icon-color="text-emerald-600"
                    always-generate
                    @generate="triggerDownload('html')"
                    @download="triggerDownload('html')"
                  />
                  <p
                    v-if="activeExport === 'html'"
                    class="px-2 pb-1 text-[10px] text-muted-foreground"
                  >
                    Build en cours, cela peut prendre une minute…
                  </p>

                  <!-- Watermark section -->
                  <p
                    class="px-2 py-1 mt-1 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground"
                  >
                    🔒 Filigrane
                  </p>

                  <!-- Watermark text input -->
                  <div class="px-2 pb-1">
                    <input
                      v-model="watermarkText"
                      type="text"
                      placeholder="Texte du filigrane"
                      class="w-full text-xs px-2 py-1 rounded border border-border bg-background focus:outline-none focus:ring-1 focus:ring-primary"
                      @click.stop
                    />
                  </div>

                  <ExportRow
                    label="PDF avec filigrane"
                    :download-url="null"
                    :is-loading="activeExport === 'pdf-watermark'"
                    icon-color="text-yellow-600"
                    always-generate
                    @generate="triggerDownload('pdf-watermark')"
                    @download="triggerDownload('pdf-watermark')"
                  />

                  <!-- Error message -->
                  <p
                    v-if="exportError"
                    class="px-2 py-1 text-[10px] text-red-500"
                  >
                    {{ exportError }}
                  </p>
                </PopoverContent>
              </PopoverPortal>
            </PopoverRoot>

            <button
              type="button"
              class="inline-flex items-center gap-1 text-xs px-2 py-1 rounded-md border border-border hover:bg-accent transition-colors"
              title="Éditer les tags"
              @click="emit('edit-tags')"
            >
              <Tag class="h-3 w-3" />
            </button>

            <button
              v-if="uploaded && !IS_DEVELOPMENT"
              type="button"
              class="inline-flex items-center gap-1 text-xs px-2 py-1 rounded-md border border-border hover:bg-destructive/10 hover:text-destructive transition-colors"
              title="Supprimer ce deck importé"
              @click="emit('delete')"
            >
              <Trash2 class="h-3 w-3" />
            </button>
          </div>
        </div>
      </div>
    </div>
  </Card>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import QRCode from "qrcode";
import {
  Calendar,
  User,
  Monitor,
  FileDown,
  Tag,
  ChevronDown,
  Loader2,
  Upload,
  Trash2,
  Tablet,
  Copy,
  Check,
} from "lucide-vue-next";
import {
  PopoverRoot,
  PopoverTrigger,
  PopoverContent,
  PopoverPortal,
} from "reka-ui";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { IS_DEVELOPMENT } from "@/constants/env";
import { triggerExport } from "@/composables/useSlides";
import ExportRow from "./ExportRow.vue";

type ExportFormat =
  | "pdf"
  | "pptx"
  | "pdf-dark"
  | "pptx-dark"
  | "pdf-watermark"
  | "html";

const props = defineProps<{
  title: string;
  image?: string;
  description?: string;
  url: string;
  presenterUrl: string;
  slidePath: string;
  author: string;
  date: string;
  tags?: string[];
  pdfUrl: string | null;
  pdfDarkUrl: string | null;
  pptxUrl: string | null;
  pptxDarkUrl: string | null;
  uploaded?: boolean;
}>();

const emit = defineEmits<{ "edit-tags": []; delete: [] }>();

const activeExport = ref<ExportFormat | null>(null);
const exportError = ref<string | null>(null);
const watermarkText = ref("CONFIDENTIEL");

function openSlide() {
  window.open(props.url, "_blank");
}

function openPresenter() {
  window.open(props.presenterUrl, "_blank");
  window.open(props.url, "_blank");
}

const absolutePresenterUrl = computed(
  () => new URL(props.presenterUrl, window.location.href).href,
);
const qrDataUrl = ref("");
const copied = ref(false);

function openDisplayOnly() {
  window.open(props.url, "_blank");
}

async function renderQr() {
  if (qrDataUrl.value || IS_DEVELOPMENT) return;
  try {
    qrDataUrl.value = await QRCode.toDataURL(absolutePresenterUrl.value, {
      margin: 1,
      width: 256,
    });
  } catch {
    qrDataUrl.value = "";
  }
}

async function copyPresenterUrl() {
  try {
    await navigator.clipboard.writeText(absolutePresenterUrl.value);
    copied.value = true;
    setTimeout(() => (copied.value = false), 1500);
  } catch {
    // clipboard unavailable (http) — the URL stays visible and selectable
  }
}

function downloadFile(url: string, fileName?: string) {
  const a = document.createElement("a");
  a.href = url;
  if (fileName) {
    // Save to disk instead of opening the page in a new tab.
    a.download = fileName;
  } else {
    a.target = "_blank";
  }
  a.click();
}

async function triggerDownload(format: ExportFormat) {
  if (activeExport.value) return;

  exportError.value = null;
  activeExport.value = format;

  try {
    const fileUrl = await triggerExport(
      props.slidePath,
      format,
      format === "pdf-watermark" ? watermarkText.value : undefined,
    );
    if (format === "html") {
      const deckName = props.slidePath.split("/").pop() || "presentation";
      // Cache-busting: the file is rebuilt on every click.
      downloadFile(`${fileUrl}?v=${Date.now()}`, `${deckName}.html`);
    } else {
      downloadFile(fileUrl);
    }
  } catch (err) {
    exportError.value = String(err).replace(/^Error:\s*/, "");
  } finally {
    activeExport.value = null;
  }
}
</script>
