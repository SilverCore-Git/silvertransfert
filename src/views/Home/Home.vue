<script setup lang="ts">
import { ref, computed, nextTick, watch, onBeforeUnmount } from 'vue';
import { formatSize, filesFromEntry } from '../../utils/file';
import { speedMeter } from '../../utils/speed';
import { uploadTransfer, entryName } from '../../lib/transfer';
import { CAP_ENDPOINT, captchaErrorMessage, loadPass } from '../../lib/captcha';
import home_json from "../../config/home.json";

// Components
import DropZone from './components/ui/DropZone.vue';
import FileList from './components/ui/FileList.vue';
import UploadProgress from './components/ui/UploadProgress.vue';
import CaptchaCheck from './components/ui/CaptchaCheck.vue';
import TransferResult from './components/ui/TransferResult.vue';
import FaqSection from './components/ui/FaqSection.vue';
import { scrollToCurrentHash } from '../../router';

// Types
interface FileItem {
  id: string;
  file: File;
  name: string;
  size: number;
  type: string;
  preview?: string;
}

// State
const isDragging = ref(false);
const files = ref<FileItem[]>([]);
const isUploading = ref(false);
const uploadPct = ref(0);
const done = ref(false);
const link = ref('');
const copied = ref(false);
const copyFailed = ref(false);
const uploadError = ref('');
const fileInputRef = ref<HTMLInputElement | null>(null);
const folderInputRef = ref<HTMLInputElement | null>(null);
// Mot de passe optionnel, en plus de la clé contenue dans le lien
const protect = ref(false);
const userPassword = ref('');
const showPassword = ref(false);
const MIN_USER_PASSWORD = 6;
const uploadRemaining = ref(0);    // octets
const uploadSpeed = ref(0);
// Annulation de l'envoi en cours (bouton "Annuler")
let uploadAbort: AbortController | null = null;
// Annulation demandée, en attente de la fin des envois et de la suppression côté serveur
const cancelling = ref(false);

// Fermer ou recharger la page pendant un envoi le perd : le navigateur demande confirmation
function confirmLeave(e: BeforeUnloadEvent) {
  e.preventDefault();
}
watch(isUploading, uploading => {
  if (uploading) window.addEventListener('beforeunload', confirmLeave);
  else window.removeEventListener('beforeunload', confirmLeave);
});
onBeforeUnmount(() => window.removeEventListener('beforeunload', confirmLeave));
onBeforeUnmount(() => releasePreviews(files.value));
const termsAccepted = ref(false);
// Bouton Envoyer cliqué sans les CGU cochées : erreur affichée et focus sur la case
const termsError = ref(false);
watch(termsAccepted, accepted => { if (accepted) termsError.value = false; });
// Captcha affiché seulement sans laissez-passer valide (gardé 7 jours)
const needsCaptcha = () => Boolean(CAP_ENDPOINT) && !loadPass();
const captchaNeeded = ref(needsCaptcha());
const captchaToken = ref('');
const captchaError = ref(false);
const captchaRef = ref<InstanceType<typeof CaptchaCheck> | null>(null);
watch(captchaToken, token => { if (token) captchaError.value = false; });
// "Mode envoi": the tool panel glides to the centre while the hero copy fades out
const focusMode = ref(false);
const panelRef = ref<HTMLElement | null>(null);
const copyRef = ref<HTMLElement | null>(null);
const showCopy = ref(true);
const copyLeaving = ref(false);
const copyStyle = ref<Record<string, string>>({});
// Le site annonce 10 Go, mais le serveur garde une petite marge technique
// jusqu'à 11.5 Go : on aligne le blocage côté client sur cette vraie limite
// plutôt que d'être rigide pile à 10 Go.
const MAX_TOTAL_SIZE = 11.5 * 1024 * 1024 * 1024;

// Icons for the "steps" and "guarantees" sections, in config order
const stepIcons: string[] = ['bi-cloud-arrow-up', 'bi-link-45deg', 'bi-trash3'];
const featureIcons: string[] = ['bi-geo-alt', 'bi-shield-lock', 'bi-hdd-stack'];

// Computed
const totalSize = computed(() => files.value.reduce((s, f) => s + f.size, 0));
const exceedsLimit = computed(() => totalSize.value > MAX_TOTAL_SIZE);
const passwordTooShort = computed(() => protect.value && userPassword.value.length < MIN_USER_PASSWORD);

const estimatedTimeRemaining = computed(() => {
  if (uploadPct.value <= 0 || uploadSpeed.value <= 0) return null;
  return formatTime(uploadRemaining.value / uploadSpeed.value);
});

function formatTime(seconds: number): string {
  if (seconds < 60) {
    return `${Math.round(seconds)} s`;
  } else if (seconds < 3600) {
    const minutes = Math.floor(seconds / 60);
    const secs = Math.round(seconds % 60);
    return `${minutes} min ${secs} s`;
  } else {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    return `${hours} h ${minutes} min`;
  }
}

// Logic
function addFiles(list: ArrayLike<File>) {
  for (const f of Array.from(list)) {
    // Chemin complet pour un fichier de dossier : deux "README.md" de sous-dossiers différents coexistent
    const name = entryName(f);
    if (files.value.some(x => x.name === name && x.size === f.size)) continue;
    const item: FileItem = {
      id: Math.random().toString(36).slice(2),
      file: f,
      name,
      size: f.size,
      type: f.type,
      // URL blob : le navigateur lit l'image sur le disque, sans copie du
      // fichier en mémoire. Un dossier s'affiche sans aperçu.
      preview: f.type.startsWith('image/') && !name.includes('/') ? URL.createObjectURL(f) : undefined
    };

    files.value.push(item);
  }
}

function releasePreviews(items: FileItem[]) {
  for (const { preview } of items) if (preview) URL.revokeObjectURL(preview);
}

function removeFile(ids: string[]) {
  releasePreviews(files.value.filter(f => ids.includes(f.id)));
  const change = () => { files.value = files.value.filter(f => !ids.includes(f.id)); };
  // Removing the last file also leaves the centred mode: one single animation for both
  if (files.value.length === ids.length) exitFocus(change);
  else animateLayout(change);
}

function onDragOver() {
  isDragging.value = true;
}

function onDragLeave() {
  isDragging.value = false;
}

async function onDrop(e: DragEvent) {
  isDragging.value = false;
  if (isUploading.value) return;
  // Entries must be read synchronously: the DataTransfer is emptied once the handler yields.
  // A folder only appears through its entry (in dataTransfer.files it is an unreadable item).
  const entries = Array.from(e.dataTransfer?.items ?? []).map(i => i.webkitGetAsEntry?.()).filter(x => x != null);
  const list = entries.length ? (await Promise.all(entries.map(filesFromEntry))).flat() : Array.from(e.dataTransfer?.files ?? []);
  if (!list.length) return;
  // Move to the centre and grow with the new files in the same animation
  enterFocus(() => addFiles(list));
}

function onInput(e: Event) {
  const input = e.target as HTMLInputElement;
  // Copy the list first: clearing the input empties input.files
  const list = input.files ? Array.from(input.files) : [];
  input.value = '';
  if (!list.length) return onPickerCancel();
  animateLayout(() => addFiles(list));
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
// Quick start, soft landing: efficient but never abrupt
const EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';
const MOVE_MS = 560;
const FADE_MS = 220;

// Animations pause in background tabs: never let the layout switch wait on them forever
// (a cancelled animation rejects .finished: treat it as settled too)
function settle(anim: Animation, ms: number) {
  return Promise.race([anim.finished.catch(() => {}), new Promise(r => setTimeout(r, ms + 50))]);
}

/**
 * FLIP on the tool panel: measure its box, apply the change (content and/or centred mode),
 * then animate position, width and height together from the old box to the new one.
 * Width/height are animated for real (no scale), so the content keeps its size and never
 * jumps. The layout box moves with its size (centred / right-aligned), so we measure where
 * it sits at the starting size and translate from there: first and last frames are exact.
 */
let layoutToken = 0;
async function animateLayout(change: () => void, toFocus?: boolean) {
  const panel = panelRef.value;
  const token = ++layoutToken;
  const first = panel?.getBoundingClientRect();
  // A newer change interrupts the running one: start from the current visual box, with the
  // previous animation's temporary styles removed (otherwise its max-width override leaks)
  panel?.getAnimations().forEach(a => a.cancel());
  panel?.classList.remove('is-resizing');
  if (panel) panel.style.maxWidth = '';
  change();
  if (toFocus !== undefined) focusMode.value = toFocus;
  await nextTick();
  if (!panel || !first || reducedMotion()) return;
  const last = panel.getBoundingClientRect();
  const resizes = Math.abs(first.width - last.width) > 1 || Math.abs(first.height - last.height) > 1;
  let start = last;
  if (resizes) {
    panel.style.maxWidth = 'none';
    panel.style.width = `${first.width}px`;
    panel.style.height = `${first.height}px`;
    start = panel.getBoundingClientRect();
    panel.style.width = '';
    panel.style.height = '';
  }
  const opts = { duration: MOVE_MS, easing: EASE };
  const anims = [panel.animate(
    [{ transform: `translate(${first.left - start.left}px, ${first.top - start.top}px)` }, { transform: 'none' }],
    opts
  )];
  if (resizes) {
    panel.classList.add('is-resizing');
    anims.push(panel.animate(
      [
        { width: `${first.width}px`, height: `${first.height}px` },
        { width: `${last.width}px`, height: `${last.height}px` }
      ],
      opts
    ));
  }
  await Promise.all(anims.map(a => settle(a, MOVE_MS)));
  if (token !== layoutToken) return; // a newer animation owns the panel now
  panel.classList.remove('is-resizing');
  panel.style.maxWidth = '';
}

// Hero copy leaving: taken out of the flow at its current spot, so the panel can start
// moving immediately while the text fades (no empty gap, no waiting). Anchored to the hero
// section, which does not move (the grid re-centres itself once the copy leaves the flow).
let copyToken = 0;
function releaseCopy() {
  const copy = copyRef.value;
  const grid = copy?.closest('.hero');
  const token = ++copyToken;
  if (!copy || !grid || reducedMotion()) {
    showCopy.value = false;
    return;
  }
  const c = copy.getBoundingClientRect();
  const g = grid.getBoundingClientRect();
  copyStyle.value = { top: `${c.top - g.top}px`, left: `${c.left - g.left}px`, width: `${c.width}px` };
  copyLeaving.value = true;
  settle(copy.animate(
    [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(-24px)' }],
    { duration: FADE_MS, easing: 'ease-out', fill: 'forwards' }
  ), FADE_MS).then(() => {
    if (token !== copyToken) return;
    showCopy.value = false;
    copyLeaving.value = false;
    copyStyle.value = {};
  });
}

async function enterFocus(change: () => void = () => {}) {
  if (focusMode.value) return animateLayout(change);
  releaseCopy();
  await animateLayout(change, true);
}

async function exitFocus(change?: () => void) {
  if (!focusMode.value) return change && animateLayout(change);
  // Cancel a copy fade still running, then let the copy come back in the final layout
  copyToken++;
  copyRef.value?.getAnimations().forEach(a => a.cancel());
  copyLeaving.value = false;
  copyStyle.value = {};
  showCopy.value = true;
  await animateLayout(change ?? (() => {}), false);
}

// A browser dialog offers either files or a folder, never both: two inputs, two buttons.
function openPicker(folder = false) {
  // A click in the progress ring bubbles up to the drop zone: no picker during an upload
  if (isUploading.value) return;
  // Open the dialog right away, inside the click's user activation (Safari is strict about
  // it); the panel glides to the centre behind it.
  (folder ? folderInputRef : fileInputRef).value?.click();
  if (focusMode.value) return;
  enterFocus();
  watchPickerClose();
}

// Browsers without the input "cancel" event: once the window gets focus back and nothing
// was picked, return to the split layout
function watchPickerClose() {
  window.addEventListener('focus', () => {
    setTimeout(() => {
      if (!files.value.length && !isUploading.value && !done.value) exitFocus();
    }, 400);
  }, { once: true });
}

// Dialog closed without choosing anything: go back to the split layout
function onPickerCancel() {
  if (!files.value.length) exitFocus();
}

async function transfer() {
  if (!files.value.length || isUploading.value || exceedsLimit.value || passwordTooShort.value) return;
  if (!termsAccepted.value) {
    termsError.value = true;
    document.getElementById('acceptTerms')?.focus();
    return;
  }
  captchaNeeded.value = needsCaptcha();   // le laissez-passer a pu expirer, page ouverte
  if (captchaNeeded.value && !captchaToken.value) {
    captchaError.value = true;
    await nextTick();
    captchaRef.value?.focus();
    return;
  }

  // Panel shrinks to the progress ring in the same smooth animation
  animateLayout(() => {
    isUploading.value = true;
    uploadError.value = '';
  });
  uploadPct.value = 0;
  uploadSpeed.value = 0;
  // Mesuré chaque seconde, même sans progression : un envoi bloqué se voit
  const measure = speedMeter();
  let sentBytes = 0, totalBytes = 0;
  measure(Date.now(), 0);
  const speedTimer = setInterval(() => {
    uploadSpeed.value = measure(Date.now(), sentBytes);
    uploadRemaining.value = totalBytes - sentBytes;
  }, 1000);

  uploadAbort = new AbortController();
  const { signal } = uploadAbort;

  try {
    // Chiffrement dans le navigateur : la clé ne quitte jamais cette page.
    const path = await uploadTransfer(files.value.map(f => f.file), {
      password: protect.value ? userPassword.value : undefined,
      captcha: captchaToken.value,
      signal,
      onProgress: (sent, total) => {
        sentBytes = sent;
        totalBytes = total;
        uploadPct.value = total ? Math.round((sent * 100) / total) : 100;
      }
    });
    link.value = `${window.location.host}${path}`;
    animateLayout(() => {
      done.value = true;
      isUploading.value = false;
    });
  } catch (error) {
    // Annulé : retour à la sélection, fichiers conservés pour un nouvel envoi
    if (!signal.aborted) console.error('Upload failed:', error);
    const captchaMessage = captchaErrorMessage(error);
    animateLayout(() => {
      uploadError.value = signal.aborted ? '' : captchaMessage ?? "L'envoi a échoué. Vérifiez votre connexion puis réessayez.";
      isUploading.value = false;
    });
  } finally {
    clearInterval(speedTimer);
    captchaToken.value = '';   // usage unique
    captchaNeeded.value = needsCaptcha();
    uploadAbort = null;
    cancelling.value = false;
  }
}

function cancelUpload() {
  if (!uploadAbort) return;
  cancelling.value = true;
  uploadAbort.abort();
}

async function copyLink() {
  copyFailed.value = false;
  try {
    await navigator.clipboard.writeText('https://' + link.value);
    copied.value = true;
    setTimeout(() => { copied.value = false; }, 2000);
  } catch {
    copyFailed.value = true;
  }
}

function reset() {
  // "Nouveau transfert": stay centred, back to an empty drop zone, and open the file dialog
  // straight away (inside the click). Cancelling it returns to the split layout.
  fileInputRef.value?.click();
  watchPickerClose();
  animateLayout(() => {
    releasePreviews(files.value);
    files.value = [];
    done.value = false;
    uploadPct.value = 0;
    link.value = '';
    copyFailed.value = false;
    uploadError.value = '';
    isUploading.value = false;
    termsAccepted.value = false;
    protect.value = false;
    userPassword.value = '';
    showPassword.value = false;
    if (fileInputRef.value) {
      fileInputRef.value.value = '';
    }
  });
}
</script>

<template>
  <div class="home">
    <section class="hero" :class="{ 'is-focus': focusMode }" id="accueil">
      <div class="container hero-grid">
        <div v-if="showCopy" ref="copyRef" class="hero-copy" :class="{ 'is-leaving': copyLeaving }" :style="copyStyle">
          <h1 class="hero-title">
            {{ home_json.hero.headline }}
            <span class="hero-title-soft">{{ home_json.hero.headlineAccent }}</span>
          </h1>
          <p class="hero-sub">{{ home_json.hero.subtitle }}</p>
        </div>

        <div ref="panelRef" class="tool-panel">
          <!-- Lives outside the v-if/v-else below so "Nouveau transfert" can open it from the result screen -->
          <input ref="fileInputRef" type="file" multiple class="hidden" @change="onInput" @cancel="onPickerCancel" />
          <input ref="folderInputRef" type="file" webkitdirectory multiple class="hidden" @change="onInput" @cancel="onPickerCancel" />
            <TransferResult
              v-if="done"
              :files-count="files.length"
              :total-size="totalSize"
              :link="link"
              :copied="copied"
              :copy-failed="copyFailed"
              @copy="copyLink"
              @reset="reset"
            />

            <div v-else class="upload-wrap">
              <DropZone
                :is-dragging="isDragging"
                :files="files"
                :is-uploading="isUploading"
                @dragover="onDragOver"
                @dragleave="onDragLeave"
                @drop="onDrop"
                @open-picker="openPicker()"
              >
                <FileList
                  :files="files"
                  @remove="removeFile"
                  @add="openPicker()"
                  @add-folder="openPicker(true)"
                />

                <template #uploading>
                  <UploadProgress :upload-pct="uploadPct" :estimated-time="estimatedTimeRemaining" :upload-speed="uploadSpeed" :cancelling="cancelling" @cancel="cancelUpload" />
                </template>
              </DropZone>

              <!-- Outside the drop zone: a button inside its role="button" would be a nested control -->
              <button v-if="!files.length && !isUploading" type="button" class="folder-pick" @click="openPicker(true)">
                <i class="bi bi-folder-plus" aria-hidden="true"></i> Choisir un dossier
              </button>

                <div v-if="files.length > 0 && !isUploading" class="file-actions">
                  <div class="protect-field">
                    <label class="terms-checkbox">
                      <input type="checkbox" v-model="protect" class="checkbox-input" aria-controls="userPassword" />
                      <span class="checkbox-custom checkbox-square" aria-hidden="true"></span>
                      <span class="terms-text">
                        Protéger par un mot de passe
                        <span class="field-hint">En plus du lien. À transmettre par un autre canal.</span>
                      </span>
                    </label>
                    <div v-if="protect" class="password-row">
                      <label for="userPassword" class="sr-only">Mot de passe du transfert</label>
                      <input
                        id="userPassword"
                        name="transfer-password"
                        v-model="userPassword"
                        :type="showPassword ? 'text' : 'password'"
                        class="password-input"
                        autocomplete="new-password"
                        placeholder="6 caractères minimum…"
                        :aria-invalid="passwordTooShort && userPassword.length > 0"
                        aria-describedby="userPasswordHint"
                      />
                      <button type="button" class="password-toggle" :aria-pressed="showPassword" @click="showPassword = !showPassword">
                        <i aria-hidden="true" class="bi" :class="showPassword ? 'bi-eye-slash' : 'bi-eye'"></i>
                        <span class="sr-only">{{ showPassword ? 'Masquer' : 'Afficher' }} le mot de passe</span>
                      </button>
                    </div>
                    <p v-if="protect" id="userPasswordHint" class="field-hint" :class="{ 'is-error': passwordTooShort && userPassword.length > 0 }">
                      {{ MIN_USER_PASSWORD }} caractères minimum. Sans lui, le fichier ne pourra pas être ouvert.
                    </p>
                  </div>

                  <label class="terms-checkbox">
                    <input
                      type="checkbox"
                      v-model="termsAccepted"
                      id="acceptTerms"
                      class="checkbox-input"
                    />
                    <span class="checkbox-custom" aria-hidden="true"></span>
                    <span class="terms-text">
                      {{ home_json.hero.termsAcceptance?.checkboxLabel || 'J\'ai lu et j\'accepte les ' }}
                      <router-link to="/cgu" class="legal-link">{{ home_json.hero.termsAcceptance?.cguLink || 'conditions générales d\'utilisation' }}</router-link>
                      {{ home_json.hero.termsAcceptance?.checkboxLabel && ' et la ' }}
                      <router-link to="/politique-de-confidentialite" class="legal-link">{{ home_json.hero.termsAcceptance?.privacyLink || 'politique de confidentialité' }}</router-link>
                    </span>
                  </label>

                  <CaptchaCheck v-if="captchaNeeded" ref="captchaRef" v-model="captchaToken" />
                  <p v-if="captchaNeeded && captchaError" role="alert" class="form-error">{{ home_json.hero.captchaRequired }}</p>

                  <p v-if="exceedsLimit" role="alert" class="form-error">
                    Taille totale trop importante ({{ formatSize(totalSize) }}). Maximum autorisé&nbsp;: 10&nbsp;Go par envoi.
                  </p>

                  <p v-if="uploadError" role="alert" class="form-error">{{ uploadError }}</p>

                  <div class="send-row">
                    <span class="size-hint">
                      {{ files.length }} fichier{{ files.length > 1 ? 's' : '' }} · {{ formatSize(totalSize) }}
                    </span>
                    <button class="send-btn" @click="transfer" :disabled="exceedsLimit || passwordTooShort" :aria-describedby="!termsAccepted ? 'sendHint' : undefined">
                      <i aria-hidden="true" class="bi bi-send-fill"/> {{ home_json.hero.sendButton?.label || 'Envoyer' }}
                    </button>
                  </div>
                  <p v-if="!termsAccepted" id="sendHint" class="send-hint" :class="{ 'is-error': termsError }" :role="termsError ? 'alert' : undefined">{{ home_json.hero.sendButton?.disabled }}</p>
                </div>
            </div>

          <ul class="tool-facts" aria-label="Conditions d'envoi">
            <li v-for="fact in home_json.hero.toolFacts" :key="fact.label">
              <i aria-hidden="true" class="bi" :class="fact.icon"></i>{{ fact.label }}
            </li>
          </ul>
        </div>
      </div>

      <router-link v-if="!focusMode" to="/#comment-ca-marche" class="scroll-cue" aria-label="Voir comment ça marche" @click="scrollToCurrentHash('/#comment-ca-marche')">
        <i aria-hidden="true" class="bi bi-chevron-down"></i>
      </router-link>
    </section>

    <section class="steps" id="comment-ca-marche">
      <div class="container">
        <h2 class="section-title">{{ home_json.steps.title }}</h2>
        <ol class="steps-list">
          <li v-for="(step, index) in home_json.steps.items" :key="step.title" class="step">
            <span class="step-icon" aria-hidden="true"><i class="bi" :class="stepIcons[index]"></i></span>
            <h3>{{ step.title }}</h3>
            <p>{{ step.text }}</p>
          </li>
        </ol>
      </div>
    </section>

    <section class="guarantees" id="presentation">
      <div class="container">
        <h2 class="section-title">{{ home_json.presentation.title }}</h2>
        <div class="bento">
          <article
            v-for="(feature, index) in home_json.presentation.features"
            :key="feature.title"
            class="bento-cell"
            :class="{ 'bento-main': index === 0 }"
          >
            <i aria-hidden="true" class="bi bento-icon" :class="featureIcons[index]"></i>
            <h3>{{ feature.title }}</h3>
            <p>{{ feature.description }}</p>
            <!-- Sécurité : le trajet d'un fichier, chiffré de bout en bout -->
            <div v-if="index === 1" class="e2ee-flow" aria-hidden="true">
              <span class="flow-node"><i class="bi bi-laptop"></i>Vous</span>
              <span class="flow-line"><span class="flow-pulse"></span></span>
              <span class="flow-node flow-server"><i class="bi bi-hdd-stack"></i>Serveur<i class="bi bi-eye-slash-fill flow-blind"></i></span>
              <span class="flow-line flow-line-late"><span class="flow-pulse"></span></span>
              <span class="flow-node"><i class="bi bi-person"></i>Destinataire</span>
            </div>
          </article>
        </div>
      </div>
    </section>

    <FaqSection />
  </div>
</template>

<style>
html {
  scroll-behavior: smooth;
}
</style>

<style scoped>
.home {
  color: var(--color-text-soft);
}

.container {
  max-width: var(--container-page);
  margin: 0 auto;
  padding: 0 1.25rem;
}

.section-title {
  font-size: clamp(1.75rem, 3vw, 2.25rem);
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--color-text);
  margin-bottom: 2.5rem;
}

/* ---------- Hero ---------- */
.hero {
  position: relative;
  min-height: calc(100dvh - 64px);
  display: flex;
  align-items: center;
  padding: 3rem 0 5rem;
  background: var(--color-bg-deep);
}

.hero-grid {
  width: 100%;
  display: grid;
  /* minmax(0, …) : une colonne ne s'élargit jamais à la taille de son contenu
     (un nom de fichier long poussait tout le panneau hors de l'écran) */
  grid-template-columns: minmax(0, 1fr);
  gap: 2.5rem;
  align-items: center;
}

.hero-copy {
  /* comes back once the panel has slid home */
  animation: copy-in 0.4s cubic-bezier(0.32, 0.72, 0, 1) 0.18s both;
}

@keyframes copy-in {
  from { opacity: 0; transform: translateX(-24px); }
  to { opacity: 1; transform: none; }
}

/* Mode envoi: one centred column, slightly wider panel */
/* leaving copy floats where it was while it fades */
.hero-copy.is-leaving {
  position: absolute;
  pointer-events: none;
  animation: none;
}

.hero.is-focus .hero-grid {
  grid-template-columns: minmax(0, 1fr);
}

.hero.is-focus .tool-panel {
  justify-self: center;
  max-width: 560px;
}

.scroll-cue {
  position: absolute;
  left: 50%;
  bottom: 1.25rem;
  width: 44px;
  height: 44px;
  margin-left: -22px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  color: var(--color-text-muted);
  font-size: var(--text-lg);
  animation: cue-in 0.6s ease-out 0.5s both, cue-bounce 2.8s ease-in-out 1.1s 3;
  transition: color 0.2s ease;
}

@media (hover: hover) {
  .scroll-cue:hover {
    color: var(--color-text);
  }
}

@keyframes cue-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes cue-bounce {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(6px); }
}

.hero-title {
  font-size: clamp(2.25rem, 5vw, 3.5rem);
  font-weight: 600;
  line-height: 1.08;
  letter-spacing: -0.03em;
  color: var(--color-text);
}

.hero-title-soft {
  display: block;
  color: var(--color-text-secondary);
}

.hero-sub {
  margin-top: 1.25rem;
  max-width: 34ch;
  font-size: var(--text-lg);
  line-height: 1.5;
  color: var(--color-text-secondary);
}

/* ---------- Tool panel (the product is the hero visual) ---------- */
.tool-panel {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: var(--container-card);
  justify-self: center;
  background: var(--color-surface-2);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-2xl);
  padding: 1rem;
}

/* While the panel resizes, the content area absorbs the change (clipped) and the facts row
   rides on the bottom edge instead of jumping */
.tool-panel > :not(.tool-facts) {
  flex: 1 1 auto;
  min-height: 0;
}

.tool-panel.is-resizing {
  overflow: hidden;
}

.tool-panel.is-resizing > :not(.tool-facts) {
  overflow: hidden;
}

.tool-facts {
  flex-shrink: 0;
}

.upload-wrap {
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
}

.tool-facts {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1.25rem;
  margin-top: 1rem;
  padding: 0.9rem 0.25rem 0.1rem;
  border-top: 1px solid var(--color-border);
  font-size: var(--text-xs);
  color: var(--color-text-muted);
}

.tool-facts li {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
}

.tool-facts i {
  color: var(--color-primary);
}

.folder-pick {
  align-self: center;
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  min-height: 44px;
  padding: 0 0.75rem;
  margin-top: -0.5rem;
  font-size: var(--text-sm);
  color: var(--color-text-secondary);
  border-radius: var(--radius-lg);
}

@media (hover: hover) {
  .folder-pick:hover {
    color: var(--color-primary);
  }
}

.file-actions {
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
  padding: 0 0.25rem;
}

.protect-field {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}

.field-hint {
  display: block;
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  transition: color 0.2s;
}

.field-hint.is-error {
  color: var(--color-danger-soft);
}

.checkbox-custom.checkbox-square {
  border-radius: 5px;
}

.password-row {
  display: flex;
  gap: 0.5rem;
  padding-left: calc(18px + 0.75rem);
}

.password-input {
  flex: 1;
  min-width: 0;
  min-height: 44px;
  padding: 0 0.9rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-button);
  background: var(--color-bg-deep);
  color: var(--color-text);
  font-family: inherit;
  font-size: var(--text-sm);
  transition: border-color 0.2s;
}

.password-input::placeholder {
  color: var(--color-text-muted);
}

.password-input:focus-visible {
  outline: none;
  border-color: var(--color-primary);
  /* anneau de 3px : la bordure seule (1px) se voyait à peine */
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--color-primary) 35%, transparent);
}

.password-input[aria-invalid='true'] {
  border-color: var(--color-danger);
}

.password-toggle {
  width: 44px;
  min-height: 44px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-button);
  background: var(--color-surface);
  color: var(--color-text-secondary);
  cursor: pointer;
  transition: background-color 0.2s, color 0.2s;
}

@media (hover: hover) {
  .password-toggle:hover {
    background: var(--hover-background);
    color: var(--color-text);
  }
}

.password-toggle:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 2px;
}

.protect-field > .field-hint {
  padding-left: calc(18px + 0.75rem);
}

.terms-checkbox {
  display: flex;
  align-items: flex-start;
  gap: 0.75rem;
  cursor: pointer;
  font-size: var(--text-sm);
  line-height: 1.5;
  color: var(--color-text-secondary);
}

.checkbox-input {
  position: absolute;
  opacity: 0;
  width: 0;
  height: 0;
}

.checkbox-custom {
  position: relative;
  width: 18px;
  height: 18px;
  min-width: 18px;
  margin-top: 2px;
  border: 1.5px solid var(--color-text-muted);
  border-radius: 9999px;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background-color 0.2s, border-color 0.2s;
}

.checkbox-custom::before {
  content: '';
  width: 4px;
  height: 8px;
  border: solid #fff;
  border-width: 0 2px 2px 0;
  transform: translateY(-1px) rotate(45deg);
  opacity: 0;
  transition: opacity 0.2s;
}

.checkbox-input:checked + .checkbox-custom {
  background: var(--color-primary-strong);
  border-color: var(--color-primary-strong);
}

.checkbox-input:checked + .checkbox-custom::before {
  opacity: 1;
}

.checkbox-input:focus-visible + .checkbox-custom {
  outline: 2px solid var(--color-primary);
  outline-offset: 2px;
}

.legal-link {
  color: var(--color-primary);
  font-weight: 500;
  text-decoration: none;
}

@media (hover: hover) {
  .legal-link:hover {
    text-decoration: underline;
  }
}

.form-error {
  font-size: var(--text-sm);
  color: var(--color-danger-soft);
}

.send-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
}

.size-hint {
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
  color: var(--color-text-secondary);
}

.send-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.6rem;
  padding: 0.75rem 1.5rem;
  border: none;
  border-radius: var(--radius-button);
  background: var(--color-primary-strong);
  color: #fff;
  font-family: inherit;
  font-size: var(--text-base);
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.2s ease, transform 0.1s ease;
}

@media (hover: hover) {
  .send-btn:hover:not(:disabled) {
    background: var(--color-primary-strong-hover);
  }
}

.send-btn:active:not(:disabled) {
  transform: translateY(1px);
}

.send-btn:disabled {
  background: var(--color-disabled);
  color: var(--color-text-muted);
  cursor: not-allowed;
}

.send-hint.is-error {
  color: var(--color-danger-soft);
  font-weight: 500;
}

.send-hint {
  margin-top: -0.5rem;
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  text-align: right;
}

/* ---------- Steps ---------- */
.steps {
  padding: 4rem 0;
  border-top: 1px solid var(--color-border);
}

.steps-list {
  position: relative;
  display: grid;
  gap: 2rem;
  list-style: none;
}

/* vertical rail on mobile */
.steps-list::before {
  content: '';
  position: absolute;
  top: 22px;
  bottom: 22px;
  left: 21px;
  width: 1px;
  background: var(--color-border);
}

.step {
  position: relative;
  padding-left: 4rem;
}

.step-icon {
  position: absolute;
  left: 0;
  top: 0;
  width: 44px;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-button);
  background: var(--color-surface-2);
  color: var(--color-primary);
  font-size: var(--text-lg);
  z-index: 1;
}

.step h3 {
  font-size: var(--text-lg);
  font-weight: 600;
  color: var(--color-text);
  line-height: 44px;
}

.step p {
  margin-top: 0.25rem;
  max-width: 32ch;
  color: var(--color-text-secondary);
  line-height: 1.6;
}

/* ---------- Schéma E2EE (carte Sécurité) ----------
   Le contenu ne voyage que chiffré : le serveur stocke le fichier sans pouvoir le lire.
   Les impulsions tournent 3 fois puis s'arrêtent ; le survol les relance. */
.e2ee-flow {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-top: 1.25rem;
  font-size: var(--text-xs);
  color: var(--color-text-secondary);
}

.flow-node {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: 0.35rem;
  position: relative;
  flex-shrink: 0;
}

.flow-node .bi {
  display: grid;
  place-items: center;
  width: 2.5rem;
  height: 2.5rem;
  border-radius: var(--radius-lg);
  background: var(--color-bg-deep);
  border: 1px solid var(--color-border);
  font-size: 1.1rem;
  color: var(--color-text);
}

.flow-server .bi:first-child {
  color: var(--color-text-muted);
}

.flow-node .flow-blind {
  position: absolute;
  top: -0.4rem;
  right: -0.4rem;
  width: 1.25rem;
  height: 1.25rem;
  border-radius: 999px;
  font-size: 0.65rem;
  background: var(--color-primary-strong);
  border: none;
  color: #fff;
}

.flow-line {
  position: relative;
  flex: 1;
  height: 2px;
  margin-bottom: 1.35rem;
  background: var(--color-border);
  overflow: hidden;
}

.flow-pulse {
  position: absolute;
  top: 0;
  left: 0;
  width: 30%;
  transform: translateX(-100%);
  height: 100%;
  background: linear-gradient(90deg, transparent, var(--color-primary), transparent);
}

@media (prefers-reduced-motion: no-preference) {
  .flow-pulse {
    animation: flow-run 3s ease-in-out 3;
  }

  .flow-line-late .flow-pulse {
    animation-delay: 1.5s;
  }

  .bento-cell:hover .flow-pulse {
    animation-iteration-count: infinite;
  }
}

/* transform plutôt que left : pas de recalcul de mise en page à chaque image */
@keyframes flow-run {
  to { transform: translateX(334%); }
}

/* ---------- Entrée du haut de page ----------
   Une fois au chargement : titre, sous-titre, puis l'outil. "backwards" seulement :
   rien ne reste appliqué après, l'animation de mise en page du panneau garde la main. */
@media (prefers-reduced-motion: no-preference) {
  .hero-title {
    animation: hero-rise 1.1s cubic-bezier(0.16, 1, 0.3, 1) 0.15s backwards;
  }

  .hero-sub {
    animation: hero-rise 1.1s cubic-bezier(0.16, 1, 0.3, 1) 0.35s backwards;
  }

  .tool-panel {
    animation: panel-rise 1.2s cubic-bezier(0.16, 1, 0.3, 1) 0.55s backwards;
  }
}

@keyframes hero-rise {
  from { opacity: 0; transform: translateY(28px); }
}

@keyframes panel-rise {
  from { opacity: 0; transform: translateY(32px) scale(0.97); }
}

/* ---------- Guarantees (bento) ---------- */
.guarantees {
  padding: 4rem 0;
  background: var(--color-bg-deep);
  border-top: 1px solid var(--color-border);
  border-bottom: 1px solid var(--color-border);
}

.bento {
  display: grid;
  gap: 1rem;
}

.bento-cell {
  background: var(--color-surface-2);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-2xl);
  padding: 1.75rem;
}

.bento-main {
  background: color-mix(in srgb, var(--color-primary-strong) 12%, var(--color-surface-2));
  border-color: color-mix(in srgb, var(--color-primary) 30%, var(--color-border));
}

.bento-icon {
  display: inline-block;
  font-size: var(--text-xl);
  color: var(--color-primary);
  margin-bottom: 1rem;
}

.bento-main .bento-icon {
  font-size: 2.5rem;
}

.bento-cell h3 {
  font-size: var(--text-lg);
  font-weight: 600;
  color: var(--color-text);
  margin-bottom: 0.5rem;
}

.bento-main h3 {
  font-size: var(--text-xl);
}

.bento-cell p {
  color: var(--color-text-secondary);
  line-height: 1.6;
  max-width: 48ch;
}

/* Form appears with the panel growth (CSS animation, no Vue transition): it leaves the DOM
   instantly, so the panel can measure its final size and shrink in a single animation */
.file-actions {
  animation: reveal-in 0.35s cubic-bezier(0.32, 0.72, 0, 1) 0.12s both;
}

@keyframes reveal-in {
  from { opacity: 0; transform: translateY(10px); }
  to { opacity: 1; transform: none; }
}

/* ---------- Breakpoints ---------- */
@media (min-width: 768px) {
  .container {
    padding: 0 2rem;
  }

  .steps, .guarantees {
    padding: 6rem 0;
  }

  .steps-list {
    grid-template-columns: repeat(3, 1fr);
    gap: 2.5rem;
  }

  /* horizontal segments joining each icon to the next one */
  .steps-list::before {
    display: none;
  }

  .step:not(:last-child)::after {
    content: '';
    position: absolute;
    top: 22px;
    left: calc(44px + 1rem);
    right: calc(-2.5rem + 1rem);
    height: 1px;
    background: var(--color-border);
  }

  .step {
    padding-left: 0;
  }

  .step-icon {
    position: relative;
    margin-bottom: 1.25rem;
  }

  .step h3 {
    line-height: 1.3;
  }

  .bento {
    grid-template-columns: 1.15fr 1fr;
    grid-template-rows: auto auto;
  }

  .bento-main {
    grid-row: span 2;
    padding: 2.5rem;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    min-height: 320px;
  }

  .bento-main .bento-icon {
    margin-bottom: auto;
    padding-bottom: 2rem;
  }
}

@media (min-width: 1024px) {
  .hero {
    padding: 4rem 0 6rem;
    min-height: min(calc(100dvh - 64px), 760px);
  }

  .hero-grid {
    grid-template-columns: 1.05fr 1fr;
    gap: 4rem;
  }

  .tool-panel {
    justify-self: end;
  }
}

/* Téléphone : mêmes éléments, échelle resserrée (marges, titres, cartes) */
@media (max-width: 767px) {
  /* Pas de hauteur d'écran imposée : le contenu commence sous l'en-tête */
  .hero {
    min-height: auto;
    padding: 2rem 0 3.5rem;
  }

  .hero-title {
    font-size: 2rem;
  }

  .hero-sub {
    margin-top: 1rem;
    font-size: 1.0625rem;
  }

  .steps, .guarantees {
    padding: 2.75rem 0;
  }

  .section-title {
    font-size: 1.5rem;
    margin-bottom: 1.75rem;
  }

  .steps-list {
    gap: 1.5rem;
  }

  .bento-cell {
    padding: 1.25rem;
  }

  .bento-icon {
    margin-bottom: 0.75rem;
  }

  .bento-main .bento-icon {
    font-size: 2rem;
  }

  .bento-cell h3,
  .bento-main h3,
  .step h3 {
    font-size: var(--text-base);
  }

  .bento-cell p {
    font-size: var(--text-sm);
  }
}

@media (max-width: 480px) {
  .send-row {
    flex-direction: column;
    align-items: stretch;
  }

  .send-btn {
    justify-content: center;
  }

  .send-hint {
    text-align: center;
  }
}
</style>
