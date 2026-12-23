// Débit moyen sur les dernières secondes (octets/s). La moyenne depuis le début
// de l'envoi mettait plusieurs minutes à suivre un changement de débit.
export function speedMeter(windowMs = 10_000) {
  const samples: { t: number, bytes: number }[] = [];
  return (t: number, bytes: number): number => {
    samples.push({ t, bytes });
    // On garde comme point de départ la dernière mesure sortie de la fenêtre
    while (samples.length > 2 && t - samples[1]!.t >= windowMs) samples.shift();
    const first = samples[0]!;
    // Un chunk renvoyé fait reculer le total : débit nul plutôt que négatif
    return t > first.t ? Math.max(0, (bytes - first.bytes) * 1000 / (t - first.t)) : 0;
  };
}
