// Runtime configuration, read from environment variables.
// Nothing here is secret by default; see .env.example.

const env = process.env;

export const config = {
  port: Number(env.PORT || 3000),
  publicBaseUrl: (env.PUBLIC_BASE_URL || '').replace(/\/$/, ''),
  dataDir: env.DATA_DIR || './data',
  githubUrl: env.GITHUB_URL || 'https://github.com/steffenbuenau/kidlin-productgap',
  roomTtlHours: Number(env.ROOM_TTL_HOURS || 24),
  maxFileMb: Number(env.MAX_FILE_MB || 100),
  maxCharsPerParty: Number(env.MAX_CHARS_PER_PARTY || 60000),
  priceEur: 50,

  // OpenAI-compatible endpoint for the model. Point this at a model you host
  // yourself (vLLM, Ollama) or at a confidential inference provider.
  llm: {
    baseUrl: (env.LLM_BASE_URL || '').replace(/\/$/, ''),
    apiKey: env.LLM_API_KEY || '',
    model: env.LLM_MODEL || '',
    transcribeModel: env.TRANSCRIBE_MODEL || '',
  },

  smtp: {
    host: env.SMTP_HOST || '',
    port: Number(env.SMTP_PORT || 587),
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
    from: env.MAIL_FROM || 'Kidlin ProductGap <no-reply@example.com>',
  },
};

export const company = {
  name: 'Kidlin Strategy GmbH',
  street: 'Leipziger Platz 15',
  careOf: 'c/o Octavus Office & Service Berlin GmbH',
  city: '10117 Berlin',
  country: 'Germany',
  register: 'Amtsgericht Berlin (Charlottenburg), HRB 271921',
  managingDirectors: ['Steffen von Bünau', 'Niels Johannes Reinhard'],
  // Placeholders: not found in the commercial register, fill in before going live.
  email: env.COMPANY_EMAIL || '[contact email to be added]',
  vatId: env.COMPANY_VAT_ID || '[VAT ID to be added]',
};

export const llmConfigured = () => Boolean(config.llm.baseUrl && config.llm.model);
export const smtpConfigured = () => Boolean(config.smtp.host);
