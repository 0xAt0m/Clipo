/*
 * clipo-voix : empreinte vocale (CAM++, sherpa-onnx) de passages d'un fichier WAV.
 *
 *   clipo-voix <modele.onnx> <fichier.wav> [debut:fin,debut:fin ...] ...
 *
 * Chaque argument après le WAV est un groupe de passages (en secondes) : une ligne
 * de nombres est écrite par groupe. Sans groupe : le fichier entier.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "sherpa-onnx/c-api/c-api.h"

static void feed(const SherpaOnnxOnlineStream *s, const SherpaOnnxWave *w, double a, double b) {
  int32_t i0 = (int32_t)(a * w->sample_rate), i1 = (int32_t)(b * w->sample_rate);
  if (i0 < 0) i0 = 0;
  if (i1 > w->num_samples) i1 = w->num_samples;
  if (i1 > i0) SherpaOnnxOnlineStreamAcceptWaveform(s, w->sample_rate, w->samples + i0, i1 - i0);
}

static int embed(const SherpaOnnxSpeakerEmbeddingExtractor *ex, const SherpaOnnxWave *w, const char *ranges) {
  const SherpaOnnxOnlineStream *s = SherpaOnnxSpeakerEmbeddingExtractorCreateStream(ex);
  if (!ranges) {
    feed(s, w, 0, (double)w->num_samples / w->sample_rate);
  } else {
    const char *p = ranges;
    while (*p) {
      char *end;
      double a = strtod(p, &end);
      if (end == p || *end != ':') break;
      p = end + 1;
      double b = strtod(p, &end);
      if (end == p) break;
      feed(s, w, a, b);
      p = end;
      if (*p == ',') p++;
    }
  }
  SherpaOnnxOnlineStreamInputFinished(s);
  int dim = SherpaOnnxSpeakerEmbeddingExtractorDim(ex);
  if (!SherpaOnnxSpeakerEmbeddingExtractorIsReady(ex, s)) {
    printf("-\n"); /* trop court */
  } else {
    const float *v = SherpaOnnxSpeakerEmbeddingExtractorComputeEmbedding(ex, s);
    for (int i = 0; i < dim; i++) printf(i ? " %.6f" : "%.6f", v[i]);
    printf("\n");
    SherpaOnnxSpeakerEmbeddingExtractorDestroyEmbedding(v);
  }
  SherpaOnnxDestroyOnlineStream(s);
  return 0;
}

int main(int argc, char **argv) {
  if (argc < 3) {
    fprintf(stderr, "usage: clipo-voix <modele.onnx> <fichier.wav> [debut:fin,...] ...\n");
    return 2;
  }
  SherpaOnnxSpeakerEmbeddingExtractorConfig cfg;
  memset(&cfg, 0, sizeof(cfg));
  cfg.model = argv[1];
  cfg.num_threads = 2;
  cfg.provider = "cpu";
  const SherpaOnnxSpeakerEmbeddingExtractor *ex = SherpaOnnxCreateSpeakerEmbeddingExtractor(&cfg);
  if (!ex) {
    fprintf(stderr, "modele illisible : %s\n", argv[1]);
    return 1;
  }
  const SherpaOnnxWave *w = SherpaOnnxReadWave(argv[2]);
  if (!w) {
    fprintf(stderr, "wav illisible : %s\n", argv[2]);
    return 1;
  }
  if (argc == 3) embed(ex, w, NULL);
  for (int i = 3; i < argc; i++) embed(ex, w, argv[i]);
  fflush(stdout);
  SherpaOnnxFreeWave(w);
  SherpaOnnxDestroySpeakerEmbeddingExtractor(ex);
  return 0;
}
