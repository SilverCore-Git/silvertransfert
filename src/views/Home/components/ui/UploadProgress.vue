<script setup lang="ts">
import { computed } from 'vue';
import { getConfigValue } from '../../../../utils/config';
import home_json from '../../../../config/home.json';

const props = defineProps<{
  uploadPct: number;
  estimatedTime?: string | null;
  uploadSpeed?: number | null;
  cancelling?: boolean;
}>();

const emit = defineEmits<{ cancel: [] }>();

const isFinalizing = computed(() => props.uploadPct >= 100);

// Débit réseau en bits (comme les box et forfaits) : Mb/s puis Gb/s
const formattedSpeed = computed(() => {
  if (!props.uploadSpeed || props.uploadSpeed <= 0) return null;
  const mbps = (props.uploadSpeed * 8) / 1e6;
  const fmt = (n: number, d: number) => n.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
  if (mbps >= 1000) return `${fmt(mbps / 1000, 2)} Gb/s`;
  return `${fmt(mbps, mbps < 10 ? 1 : 0)} Mb/s`;
});
</script>

<template>
  <div class="ring-uploading">
    <div class="arc-wrap" :class="{ 'finalizing': isFinalizing }" role="progressbar" aria-label="Progression de l'envoi" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="Math.round(uploadPct)">
      <svg viewBox="0 0 80 80" class="arc-svg" aria-hidden="true">
        <circle cx="40" cy="40" r="34" fill="none" stroke="rgba(255,255,255,0.05)" stroke-width="5"/>
        <circle cx="40" cy="40" r="34" fill="none" stroke="url(#vg)" stroke-width="5"
          stroke-linecap="round"
          :stroke-dasharray="213.6"
          :stroke-dashoffset="213.6 * (1 - uploadPct / 100)"
          transform="rotate(-90 40 40)"
          style="transition: stroke-dashoffset 0.18s ease"
        />
        <defs>
          <linearGradient id="vg" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" style="stop-color: var(--color-primary-soft)"/>
            <stop offset="100%" style="stop-color: var(--color-primary-strong)"/>
          </linearGradient>
        </defs>
      </svg>
      <span class="arc-pct">
        <template v-if="!isFinalizing">
          {{ Math.round(uploadPct) }}&nbsp;%
        </template>
        <template v-else>
          <i aria-hidden="true" class="bi bi-check-lg final-icon"></i>
        </template>
      </span>
    </div>
    <span class="upload-lbl" aria-live="polite">
      <template v-if="cancelling">
        {{ home_json.uploadProgress?.cancelling || 'Annulation…' }}
      </template>
      <template v-else-if="!isFinalizing">
        {{ home_json.uploadProgress?.uploading || 'Envoi en cours' }}<span v-if="uploadPct >= 100">.</span><span v-else>…</span>
      </template>
      <template v-else>
        {{ home_json.uploadProgress?.finalizing || 'Finalisation' }}
      </template>
    </span>
    <!-- Temps restant et débit sur une seule ligne -->
    <p v-if="!isFinalizing && !cancelling && (estimatedTime || formattedSpeed)" class="upload-meta">
      <span v-if="estimatedTime">{{ getConfigValue('home.uploadProgress.timeRemaining', { time: estimatedTime }) }}</span>
      <span v-if="estimatedTime && formattedSpeed" class="meta-sep" aria-hidden="true">·</span>
      <span v-if="formattedSpeed">{{ formattedSpeed }}</span>
    </p>
    <span v-else-if="isFinalizing" class="finalizing-lbl">{{ home_json.uploadProgress?.preparingLink || 'Préparation du lien…' }}</span>
    <!-- .stop : le clic ne doit pas atteindre la zone de dépôt (sélecteur de fichiers) -->
    <button v-if="!isFinalizing" type="button" class="cancel-btn" :disabled="cancelling" @click.stop="emit('cancel')">
      <template v-if="cancelling">
        <span class="spinner-small" aria-hidden="true"></span>
        {{ home_json.uploadProgress?.cancelling || 'Annulation…' }}
      </template>
      <template v-else>
        <i aria-hidden="true" class="bi bi-x-lg"></i>
        {{ home_json.uploadProgress?.cancel || 'Annuler' }}
      </template>
    </button>
  </div>
</template>

<style scoped>
.ring-uploading {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.8rem;
  padding: 2rem;
  pointer-events: none;
  animation: fadeIn 0.4s ease-out;
}

.arc-wrap {
  position: relative;
  width: 72px;
  height: 72px;
  animation: scaleIn 0.5s ease-out;
}

.arc-wrap.finalizing {
  animation: pulse 1s ease-in-out infinite;
}

.arc-svg {
  width: 72px;
  height: 72px;
}

.arc-pct {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--text-sm);
  font-weight: 700;
  color: var(--color-primary-soft);
  font-variant-numeric: tabular-nums;
}

.final-icon {
  font-size: var(--text-lg);
  color: var(--color-success);
  animation: checkmark-pop 0.5s ease-out;
}

@keyframes checkmark-pop {
  0% {
    transform: scale(0);
    opacity: 0;
  }
  50% {
    transform: scale(1.2);
    opacity: 1;
  }
  100% {
    transform: scale(1);
    opacity: 1;
  }
}

.upload-lbl {
  font-size: var(--text-xs);
  color: var(--color-text);
  transition: color 0.3s, background-color 0.3s, border-color 0.3s, box-shadow 0.3s, transform 0.3s, opacity 0.3s;
}

.finalizing-lbl {
  font-size: var(--text-xs);
  color: var(--color-success);
  font-style: italic;
  animation: pulse 1s ease-in-out infinite;
}



/* Finalization Animation */
@keyframes pulse {
  0%, 100% {
    opacity: 1;
  }
  50% {
    opacity: 0.7;
  }
}

@keyframes scaleIn {
  from {
    opacity: 0;
    transform: scale(0.9);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}

@keyframes fadeIn {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}
/* Chiffres à chasse fixe : la ligne ne bouge pas quand les valeurs changent */
.upload-meta {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  margin: 0;
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.meta-sep {
  opacity: 0.6;
}

/* Le conteneur ignore les clics (pointer-events: none) : le bouton les réactive */
.cancel-btn {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  min-height: 44px;
  margin-top: 0.2rem;
  padding: 0 1rem;
  border: none;
  border-radius: var(--radius-button);
  background: none;
  color: var(--color-text-secondary);
  font-family: inherit;
  font-size: var(--text-sm);
  font-weight: 500;
  cursor: pointer;
  transition: color 0.2s ease, background-color 0.2s ease;
}

.cancel-btn:focus-visible {
  outline: 2px solid var(--color-primary-soft);
  outline-offset: 2px;
}

/* Annulation en cours : le serveur supprime les chunks déjà reçus */
.cancel-btn:disabled {
  cursor: progress;
}

.spinner-small {
  display: inline-block;
  width: 14px;
  height: 14px;
  border: 2px solid color-mix(in srgb, var(--color-text-secondary) 30%, transparent);
  border-top-color: var(--color-text-secondary);
  border-radius: 50%;
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

@media (hover: hover) {
  .cancel-btn:not(:disabled):hover {
    color: var(--color-text);
    background: var(--color-surface);
  }
}
</style>
