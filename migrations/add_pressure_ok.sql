-- Migration: campo "pressione verificata sì/no" nel registro interventi
-- Molti acquedotti hanno pressioni ridotte: il valore in bar resta facoltativo
ALTER TABLE public.hydrant_interventions
  ADD COLUMN IF NOT EXISTS pressure_ok boolean;

COMMENT ON COLUMN public.hydrant_interventions.pressure_ok IS 'Prova acqua: la pressione è stata verificata (sì/no).';

NOTIFY pgrst, 'reload schema';
