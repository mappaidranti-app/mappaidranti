export type HydrantStatus = "Funzionante" | "Non funzionante" | "Da verificare";

export type HydrantCondition = "NUOVO" | "DISCRETO" | "SUFFICIENTE" | "PESSIMO / DANNEGGIATO";

export type HydrantType = "A COLONNA" | "SOTTOSUOLO";

/** Stato del pozzetto (a terra, affiancato alla colonna) */
export type PitStatus = "apre_facilmente" | "bloccato" | "non_ispezionabile";

/** Stato del cappellotto della colonna idrante */
export type CappellottoStatus = "integro" | "mancante" | "danneggiato";

export type Hydrant = {
  id: string;
  code: string;
  type: HydrantType;
  status: HydrantStatus;
  condition?: HydrantCondition | null;
  dn?: string | null;
  caps_present?: boolean | null;
  caps_quantity?: number | null;
  chains_present?: boolean | null;
  chains_quantity?: number | null;
  /** @deprecated Usare cappellotto_status */
  attached_pit?: boolean | null;
  notes: string | null;
  latitude: number;
  longitude: number;
  /** Foto panoramica */
  photo_url: string | null;
  /** Foto ravvicinata */
  closeup_photo_url?: string | null;
  created_at?: string;
  municipality_id?: string | null;
  hamlet?: string | null;
  street?: string | null;
  street_number?: string | null;
  connections?: string[];
  sign_present?: boolean | null;
  accessibility?: string | null;
  /** Presenza del pozzetto */
  has_pit?: boolean | null;
  /** @deprecated Usare pit_status */
  pit_inspectable?: boolean | null;
  pit_photo_url?: string | null;
  needs_painting?: boolean | null;
  /** Stato di apertura del pozzetto */
  pit_status?: PitStatus | null;
  /** Stato del cappellotto della colonna idrante */
  cappellotto_status?: CappellottoStatus | null;
  /** Presenza di perdita d'acqua visibile */
  water_leak?: boolean | null;
  /** Tracciabilità: chi ha censito e chi ha modificato per ultimo */
  created_by?: string | null;
  created_by_name?: string | null;
  updated_at?: string | null;
  updated_by?: string | null;
  updated_by_name?: string | null;
};

export type HydrantFormState = {
  code: string;
  street: string;
  street_number: string;
  type: HydrantType;
  connections: string[];
  status: HydrantStatus | null;
  condition: HydrantCondition | null;
  uni45Count: number;
  uni70Count: number;
  caps_status: "OK" | "KO" | null;
  missingCaps: number | null;
  chains_status: "OK" | "KO" | null;
  missingChains: number | null;
  sign_present: boolean | null;
  accessibility: string;
  notes: string;
  /** Presenza del pozzetto */
  has_pit: boolean | null;
  /** Stato di apertura del pozzetto */
  pit_status: PitStatus | null;
  needs_painting: boolean | null;
  /** Stato del cappellotto colonna */
  cappellotto_status: CappellottoStatus | null;
  /** Presenza di perdita d'acqua visibile */
  water_leak: boolean | null;
};

/** Tipo di intervento del registro manutenzione */
export type InterventionCategory =
  | "verifica"
  | "prova_acqua"
  | "verniciatura"
  | "tappi"
  | "catenelle"
  | "riparazione"
  | "altro";

export type InterventionOutcome = "positivo" | "negativo" | "parziale";

/** Voce del registro manutenzione di un idrante */
export type HydrantIntervention = {
  id: string;
  hydrant_id: string;
  municipality_id: string | null;
  /** Data dell'intervento (YYYY-MM-DD) */
  performed_at: string;
  category: InterventionCategory;
  code: string | null;
  outcome: InterventionOutcome | null;
  /** Prova acqua: l'acqua arriva? */
  water_ok: boolean | null;
  /** Prova acqua: pressione verificata? (molti acquedotti hanno pressioni ridotte) */
  pressure_ok: boolean | null;
  /** Prova acqua: pressione misurata in bar (facoltativa) */
  pressure_bar: number | null;
  /** Tappi / catenelle montati */
  quantity: number | null;
  /** Chi ha eseguito l'intervento (operatore o ditta, con eventuale codice) */
  performed_by: string | null;
  notes: string | null;
  photo_url: string | null;
  /** Stato dell'idrante dopo l'intervento, se indicato */
  status_after: HydrantStatus | null;
  created_by_name: string | null;
  created_at: string;
};

/** Voce della tabella codifiche intervento */
export type InterventionCode = {
  code: string;
  description: string;
  category: string | null;
  is_active: boolean;
};
