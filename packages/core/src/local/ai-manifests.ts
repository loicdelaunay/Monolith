/**
 * Ressources épinglées de l'IA locale auxiliaire (mêmes versions que la v1) : révision, taille et
 * empreinte SHA-256 de chaque fichier. Rien n'est téléchargé sans l'accord de l'utilisateur.
 */
export interface PinnedFile {
  path: string;
  size: number;
  sha256: string;
}

export interface ModelManifest {
  id: 'lancet' | 'minilm' | 'whisper-tiny' | 'whisper-base' | 'whisper-small' | 'pocket-tts';
  version: string;
  /** Dépôt Hugging Face, révision figée et préfixe des fichiers dans le dépôt. */
  repo: string;
  revision: string;
  prefix: string;
  files: PinnedFile[];
}

/** LANCET Nano 0.4.3 : classifieur de risque des commandes shell (Apache-2.0 / MIT). */
export const LANCET_MANIFEST: ModelManifest = {
  id: 'lancet',
  version: '0.4.3',
  repo: 'fingerthief/lancet-nano',
  revision: '2450cfbea514baef810f4087d6d31854783f3d2e',
  prefix: 'bundle/',
  files: [
    { path: 'model/encoder-int8.onnx', size: 110550587, sha256: '4e7d6a53d27a7321a2638a4bf446301e8e343c51000963331469e3ab20aae2a4' },
    { path: 'model/head.npz', size: 4732426, sha256: '0dfbd5aa5a6891d05cd7bc364fa69bc662de77b11d93fa526ae863af1bac256e' },
    { path: 'model/vocab.json', size: 703051, sha256: '43bb485f4de0f2fd49b370bef4efab23ea3ab6d0019e72bdd9cec1436a6eaa2b' },
    { path: 'model/merges.txt', size: 294364, sha256: '5d346f84939a98df0cde902df7d60154b461cde1b90dc653ab9b81d74e752a4d' },
    { path: 'model/model.json', size: 1996, sha256: '85f6682e709a3dcfb59f2a9b3d79e83184a9deef0ef5f85f8912d369ae091b89' },
    { path: 'model/export.json', size: 1231, sha256: '2276cd2d2644024bb73db7a3e56636cc12a7226b049287a1d80f27f9641293ea' },
    { path: 'classify.py', size: 7414, sha256: 'ccff76b3842a56b06a0abba75ea432aaea8c278b8f900a0b9d5889ec14c00320' },
    { path: 'LICENSE.md', size: 2403, sha256: '04f6d7fe560287cfa8ddf07a4f4c762953f519d5a751f8d91bb0dd78ea787df0' },
    { path: 'MODEL-LICENSE.md', size: 2378, sha256: '58dead362837a67162c78729d5c2f4614ee0399bbbe5b109fe8b92d8256e0817' },
    { path: 'NOTICE.txt', size: 4872, sha256: '1b631b00a85f322591d801ba4e74f948228002c7120e88fae8a4ee6426048451' },
    { path: 'THIRD-PARTY-NOTICES.md', size: 6408, sha256: 'b492884a055bf4e61e94d9241e0cf3fa6c491e80d753728d7c7470cf6070c4b5' },
    { path: 'licenses/Apache-2.0.txt', size: 11358, sha256: 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30' },
    { path: 'licenses/CodeT5-BSD-3-Clause.txt', size: 1481, sha256: 'd9d01e877963904b9c62f38bacb7237191a8ce069d3a0be4f2418a5f6153a577' },
    { path: 'licenses/MIT.txt', size: 1036, sha256: '508a77d2e7b51d98adeed32648ad124b7b30241a8e70b2e72c99f92d8e5874d1' },
    { path: 'licenses/pi-jev-guard-MIT.txt', size: 1073, sha256: '41384dc5cf15ef69653ce54c918e0e90e6771eec108ab080ab02021f56b07ebe' },
  ],
};

/** paraphrase-multilingual-MiniLM-L12-v2 (export ONNX quantifié Xenova, Apache-2.0) : 384 dimensions. */
export const MINILM_MANIFEST: ModelManifest = {
  id: 'minilm',
  version: 'paraphrase-multilingual-MiniLM-L12-v2',
  repo: 'Xenova/paraphrase-multilingual-MiniLM-L12-v2',
  revision: '2c4055b12046f11709e9df2c122e59ffbdc2f900',
  prefix: '',
  files: [
    { path: 'onnx/model_quantized.onnx', size: 118308126, sha256: '66fc00f5f29afcaff34092e1bdd20008ca3918265a82fb9695a551e510cc4ebc' },
    { path: 'tokenizer.json', size: 17082913, sha256: 'b60b6b43406a48bf3638526314f3d232d97058bc93472ff2de930d43686fa441' },
  ],
};

/**
 * Whisper (OpenAI, MIT) converti pour CTranslate2 par Systran : reconnaissance vocale sur le CPU (int8).
 * Mêmes tokenizer et vocabulaire pour les trois tailles.
 */
const WHISPER_SHARED = [
  { path: 'tokenizer.json', size: 2203239, sha256: 'fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab' },
  { path: 'vocabulary.txt', size: 459861, sha256: '34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913' },
];
export const WHISPER_MANIFESTS: Record<'whisper-tiny' | 'whisper-base' | 'whisper-small', ModelManifest> = {
  'whisper-tiny': {
    id: 'whisper-tiny',
    version: 'faster-whisper-tiny',
    repo: 'Systran/faster-whisper-tiny',
    revision: 'd90ca5fe260221311c53c58e660288d3deb8d356',
    prefix: '',
    files: [
      { path: 'model.bin', size: 75538270, sha256: 'dcb76c6586fc06cbdac6dd21f14cfd129cc4cdd9dce19bf4ffa62e59cbe6e6d1' },
      { path: 'config.json', size: 2249, sha256: 'a73a28cdfe1c43ccc7202fa333d1f89c202477271407ae9a7f19afa52039cac8' },
      ...WHISPER_SHARED,
    ],
  },
  'whisper-base': {
    id: 'whisper-base',
    version: 'faster-whisper-base',
    repo: 'Systran/faster-whisper-base',
    revision: 'ebe41f70d5b6dfa9166e2c581c45c9c0cfc57b66',
    prefix: '',
    files: [
      { path: 'model.bin', size: 145217532, sha256: 'd01c3014881c9c6f3133c182f3d2887eb6ca1c789a7538c5c007196857a0a6a9' },
      { path: 'config.json', size: 2309, sha256: '56a6d8110d311f19c8f0471e562832c7527f146b567275bfca59fcf7c184da9a' },
      ...WHISPER_SHARED,
    ],
  },
  'whisper-small': {
    id: 'whisper-small',
    version: 'faster-whisper-small',
    repo: 'Systran/faster-whisper-small',
    revision: '536b0662742c02347bc0e980a01041f333bce120',
    prefix: '',
    files: [
      { path: 'model.bin', size: 483546902, sha256: '3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671' },
      { path: 'config.json', size: 2370, sha256: 'b55496ac7940a7ae47d2c01eab40edfd8701feec1229d9cce3b40014383fb828' },
      ...WHISPER_SHARED,
    ],
  },
};

/**
 * Kyutai Pocket TTS (100 M de paramètres, CPU) : synthèse vocale en français et en anglais, sans le
 * clonage de voix (dépôt sans compte à créer). Poids CC BY 4.0 (attribution : Kyutai). Voix retenues :
 * Estelle, Marius, Javert (CC0), Alba, Fantine et Charles (CC BY 4.0 : Alba MacKenna, jeu VCTK) ; les
 * voix à usage non commercial (Expresso, EARS) sont écartées.
 */
export const POCKET_TTS_MANIFEST: ModelManifest = {
  id: 'pocket-tts',
  version: 'pocket-tts-without-voice-cloning',
  repo: 'kyutai/pocket-tts-without-voice-cloning',
  revision: '0fc18535ef60b43603130f82832a2b6dbbe6b04b',
  prefix: 'languages/',
  files: [
    { path: 'french/model.safetensors', size: 219029196, sha256: '56366cfed6c25bfcd3bf4c61e66e06efaf52e78a5d06e1dcade1c588495bc699' },
    { path: 'french/tokenizer.json', size: 246403, sha256: '6211acffe9cb95172f71f0051f18e26ea305b2b32ea00b331ee976551c70887f' },
    { path: 'french/embeddings/estelle.safetensors', size: 7571256, sha256: 'd9efd55657f74ba9483caec23f9fd1d155e121b058feef86af3760d54ea8aa15' },
    { path: 'french/embeddings/alba.safetensors', size: 6244152, sha256: '4c80b1438668290542068bbc9515abd2c267f4cc86764c6633fcde395d1b2681' },
    { path: 'french/embeddings/fantine.safetensors', size: 6440760, sha256: '2ebba7baef8586851c589226e58414b21386a20dbac4c45746cd4317e51ff57b' },
    { path: 'french/embeddings/marius.safetensors', size: 6244152, sha256: 'f2b741148f2bc01f617e0aedfc5767f477b150b36f98490fa49f8ed0a39556fd' },
    { path: 'french/embeddings/javert.safetensors', size: 6145848, sha256: 'de53da3263a749289bfed884faab4aba87541133828af506412f88becd3adbc1' },
    { path: 'french/embeddings/charles.safetensors', size: 6195000, sha256: '956942f32745023f512ca99a45514648c8bbf4a4edc5bb5fdcb7c1a5dd5fbf97' },
    { path: 'english/model.safetensors', size: 219029196, sha256: '4c56cbd171c63e8a26ea61f5d48b8a0cd8f3c51f4652c0ab9a19bfcced8c931d' },
    { path: 'english/tokenizer.json', size: 245020, sha256: 'f498428e1eafee50492f7be13dc9bfafcfc12e508cd0eb1b01c92ecd5d8c6687' },
    { path: 'english/embeddings/estelle.safetensors', size: 7571256, sha256: '20c008682e0ffff57fc642fa8c61f711b1789bd0f42c50d0d0c5e55ae09fbc67' },
    { path: 'english/embeddings/alba.safetensors', size: 6244152, sha256: '5850f417028fb2bf6de31e5e395e56ee7a21ac0e52ef31aebd4a6a2847d72e9c' },
    { path: 'english/embeddings/fantine.safetensors', size: 6440760, sha256: '2c3cde0d2324a9bf4d77dc28f9bfb9fe78e8e1f8c29a412f035fb4855b09fda3' },
    { path: 'english/embeddings/marius.safetensors', size: 6244152, sha256: '05621a1fa88bfe110063dd6fd206d0262891e374a36a04edc309317e961f14c9' },
    { path: 'english/embeddings/javert.safetensors', size: 6145848, sha256: '2bfe465c053195e9650cbdee889de3c941971ced3f2c69f71ad3e91cde202948' },
    { path: 'english/embeddings/charles.safetensors', size: 6195000, sha256: '007c66f069aa3a564139974e5d4e1e1902ae95d91e76963bee64f4309a75cf8f' },
  ],
};

/** Python autonome (python-build-standalone) : version, publication et empreinte par plateforme. */
export const PYTHON_RUNTIME = {
  version: '3.13.15',
  release: '20260901',
  targets: {
    'win32-x64': { triple: 'x86_64-pc-windows-msvc', sha256: '9bcc038a0bf180612ed56dec93d4977d035e80b8d9320ef51a38c287baf134b7' },
    'win32-arm64': { triple: 'aarch64-pc-windows-msvc', sha256: 'ce87247378f43f88e0202a0fa6d3cdb5f5fb246a3bc61b2fb604bd49b7862508' },
    'darwin-x64': { triple: 'x86_64-apple-darwin', sha256: '49f0d97f506b855eed60b74a8ac138595c5b39799a6aa5e0d7ca8abe1019a4d4' },
    'darwin-arm64': { triple: 'aarch64-apple-darwin', sha256: 'b9054a9d3d54f4cb5573d44907fddb29874b08909bde73f29f2868cf872223ee' },
    'linux-x64': { triple: 'x86_64-unknown-linux-gnu', sha256: '0651dd7157d3debf769e15a52c1de9de7fbcdc36ba72faf79fde3c44f14d9461' },
  } as Record<string, { triple: string; sha256: string }>,
};

/** Dépendances CPU (roues binaires uniquement), communes aux deux modèles. */
export const PYTHON_DEPENDENCIES = ['numpy==2.2.6', 'tokenizers==0.22.2', 'onnxruntime==1.23.2'];

/** Dépendances de la reconnaissance vocale (environnement séparé : les autres composants ne sont pas réinstallés). */
export const WHISPER_DEPENDENCIES = [...PYTHON_DEPENDENCIES, 'faster-whisper==1.2.1', 'ctranslate2==4.9.4', 'av==19.1.0'];

/**
 * Dépendances de Pocket TTS (PyTorch CPU). Sous Linux, la roue PyTorch de PyPI embarque CUDA (plusieurs
 * Go) : la version CPU vient de l'index PyTorch. tokenizers est épinglé (la 1.0 change son interface).
 */
export function speechDependencies(platform: NodeJS.Platform = process.platform): string[] {
  return ['numpy==2.2.6', 'tokenizers==0.22.2', platform === 'linux' ? 'torch==2.16.0+cpu' : 'torch==2.16.0', 'pocket-tts==4.0.1'];
}
export const PYTORCH_CPU_INDEX = 'https://download.pytorch.org/whl/cpu';
