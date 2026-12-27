<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { CAP_ENDPOINT, loadCapWidget } from '../../../../lib/captcha';

// Jeton Cap, vide tant que la vérification n'est pas réussie (ou s'il expire)
const token = defineModel<string>({ required: true });
const failed = ref(false);
const widget = ref<HTMLElement | null>(null);

async function load() {
  failed.value = false;
  try { await loadCapWidget(); } catch { failed.value = true; }
}
onMounted(load);

defineExpose({
  focus: () => widget.value?.shadowRoot?.querySelector<HTMLElement>('[part="trigger"]')?.focus(),
});
</script>

<template>
  <p v-if="failed" role="alert" class="captcha-failed">
    La vérification anti-robot n'a pas pu se charger. Vérifiez votre connexion ou votre bloqueur de publicités.
    <button type="button" class="captcha-retry" @click="load">Réessayer</button>
  </p>
  <cap-widget
    v-else
    ref="widget"
    :data-cap-api-endpoint="CAP_ENDPOINT"
    data-cap-lang="fr"
    data-cap-theme="dark"
    @solve="token = $event.detail.token"
    @reset="token = ''"
  ></cap-widget>
</template>

<style scoped>
cap-widget {
  display: block;
  min-height: 58px;
  --cap-widget-width: 100%;
  --cap-background: var(--color-surface-2);
  --cap-border-color: var(--color-border);
  --cap-color: var(--color-text);
  --cap-spinner-color: var(--color-primary);
  --cap-font: inherit;
}

.captcha-failed {
  font-size: var(--text-sm);
  color: var(--color-danger-soft);
}

.captcha-retry {
  border: none;
  padding: 0;
  background: none;
  color: var(--color-primary);
  font: inherit;
  font-weight: 500;
  text-decoration: underline;
  cursor: pointer;
}
</style>
