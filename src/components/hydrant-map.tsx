"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  CircleMarker,
  MapContainer,
  Marker,
  TileLayer,
  Tooltip,
  useMap,
  useMapEvents,
} from "react-leaflet";
import L, { type LatLngExpression } from "leaflet";
import {
  ArrowLeft,
  Crosshair,
  Database,
  Loader2,
  LocateFixed,
  MapPinPlus,
  Navigation,
  Save,
  Search,
  ShieldCheck,
  Siren,
  X,
  ChevronDown,
  Camera,
  Droplets,
} from "lucide-react";
import { isSupabaseConfigured, supabase } from "@/lib/supabase";
import { FlameLogo } from "@/components/flame-logo";
import { uploadHydrantPhoto } from "@/lib/photos";
import { MaintenanceSection } from "@/components/maintenance-section";
import type { CappellottoStatus, Hydrant, HydrantCondition, HydrantFormState, HydrantStatus, HydrantType, PitStatus } from "@/types/hydrant";

const DEFAULT_CENTER: LatLngExpression = [41.9028, 12.4964];
const STATUS_LABELS: Record<HydrantStatus, string> = {
  Funzionante: "Funzionante",
  "Non funzionante": "Non funzionante",
  "Da verificare": "Da verificare",
};

const SAMPLE_STREETS = [
  "Via Roma",
  "Via Garibaldi",
  "Via Dante Alighieri",
  "Corso Vittorio Emanuele",
  "Via Giuseppe Mazzini",
  "Via Stazione",
  "Via Matteotti",
  "Via Marconi",
  "Via Verdi",
  "Via Veneto",
  "Via Nazionale",
  "Via Cavour",
  "Via Trieste",
  "Via Milano",
  "Via Torino",
];

const emptyForm: HydrantFormState = {
  code: "",
  street: "",
  street_number: "",
  type: "A COLONNA",
  connections: [],
  status: null,
  condition: null,
  uni45Count: 0,
  uni70Count: 0,
  caps_status: null,
  missingCaps: null,
  chains_status: null,
  missingChains: null,
  sign_present: null,
  accessibility: "",
  notes: "",
  has_pit: null,
  pit_status: null,
  needs_painting: null,
  cappellotto_status: null,
  water_leak: null,
};

/** Simbolo della colonna idrante (bianco, dentro il segnaposto) */
const COLONNA_SVG =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="#fff" aria-hidden="true"><rect x="8.5" y="2.5" width="7" height="3" rx="1"/><rect x="7" y="5.5" width="10" height="13.5" rx="2"/><rect x="3.5" y="9.5" width="3.5" height="4.5" rx="1"/><rect x="17" y="9.5" width="3.5" height="4.5" rx="1"/><rect x="5" y="19" width="14" height="2.5" rx="1"/></svg>';

/** Simbolo del chiusino a terra (idrante sottosuolo) */
const SOTTOSUOLO_SVG =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M7 9.5h10M5.5 12h13M7 14.5h10"/></svg>';

const iconCache = new Map<string, L.DivIcon>();

/** Confronto dei nomi dei comuni senza maiuscole, accenti, apostrofi e spazi doppi */
function normalizeMunicipalityName(name: string) {
  return name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** Ricostruisce lo stato del modulo da un idrante salvato (per la modifica). */
function formFromHydrant(h: Hydrant): HydrantFormState {
  const dn = h.dn || "";
  const count = (uni: string) => Number(dn.match(new RegExp(`UNI ${uni} \\((\\d+)\\)`))?.[1] ?? 0);
  const okKo = (present: boolean | null | undefined) => (present === true ? "OK" : present === false ? "KO" : null);
  return {
    code: h.code || "",
    street: h.street || "",
    street_number: h.street_number || "",
    type: String(h.type || "").trim().toLowerCase() === "sottosuolo" ? "SOTTOSUOLO" : "A COLONNA",
    connections: h.connections ?? [],
    status: h.status ?? null,
    condition: h.condition ?? null,
    uni45Count: count("45"),
    uni70Count: count("70"),
    caps_status: okKo(h.caps_present),
    missingCaps: h.caps_present === false ? (h.caps_quantity ?? 1) : 0,
    chains_status: okKo(h.chains_present),
    missingChains: h.chains_present === false ? (h.chains_quantity ?? 1) : 0,
    sign_present: h.sign_present ?? null,
    accessibility: h.accessibility || "",
    notes: h.notes || "",
    has_pit: h.has_pit ?? null,
    pit_status: h.pit_status ?? null,
    needs_painting: h.needs_painting ?? null,
    cappellotto_status: h.cappellotto_status ?? null,
    water_leak: h.water_leak ?? null,
  };
}

const STATUS_PIN_CLASS: Record<HydrantStatus, string> = {
  Funzionante: "hydrant-pin--st-ok",
  "Da verificare": "hydrant-pin--st-review",
  "Non funzionante": "hydrant-pin--st-ko",
};

/**
 * Segnaposto per tipo di idrante: la forma indica il tipo (colonna = goccia, sottosuolo = rombo).
 * Colore: nella mappa di consultazione per tipo (rosso / viola); nella mappa operativa
 * (`status` valorizzato) per stato (verde / arancio / rosso).
 * `highlighted` = idrante della lista "Idranti vicini".
 */
function hydrantTypeIcon(type: string | null | undefined, highlighted = false, status?: HydrantStatus | null) {
  const isSottosuolo = String(type || "").trim().toLowerCase() === "sottosuolo";
  const statusClass = status ? STATUS_PIN_CLASS[status] ?? "hydrant-pin--st-review" : "";
  const key = `${isSottosuolo ? "s" : "c"}-${highlighted ? 1 : 0}-${statusClass}`;
  let icon = iconCache.get(key);
  if (!icon) {
    const classes = [
      "hydrant-pin",
      "hydrant-pin--icon",
      isSottosuolo ? "hydrant-pin--sottosuolo" : "hydrant-pin--colonna",
      statusClass,
      highlighted ? "hydrant-pin--closest" : "",
    ].join(" ");
    const size = highlighted ? 40 : 32;
    icon = L.divIcon({
      className: "",
      html: `<div class="${classes}"><span>${isSottosuolo ? SOTTOSUOLO_SVG : COLONNA_SVG}</span></div>`,
      iconSize: [size, size],
      // il segnaposto è ruotato di 45° e sporge sotto il riquadro: l'ancora è sulla punta
      iconAnchor: [size / 2, Math.round(size * (isSottosuolo ? 1.2 : 1.22))],
    });
    iconCache.set(key, icon);
  }
  return icon;
}

const draftIcon = L.divIcon({
  className: "",
  html: '<div class="hydrant-pin hydrant-pin--draft"></div>',
  iconSize: [30, 30],
  iconAnchor: [15, 30],
});


const userIcon = L.divIcon({
  className: "",
  html: '<div class="user-pin"></div>',
  iconSize: [18, 18],
  iconAnchor: [9, 9],
});

function LocationFlyTo({ position }: { position: LatLngExpression | null }) {
  const map = useMap();

  useEffect(() => {
    if (position) {
      map.flyTo(position, 16, { duration: 0.8 });
    }
  }, [map, position]);

  return null;
}

function BoundsFlyTo({ bounds }: { bounds: L.LatLngBoundsExpression | null }) {
  const map = useMap();

  useEffect(() => {
    if (bounds) {
      // Margini per non finire sotto la barra in alto e la lista "Idranti vicini"
      const isDesktop = window.innerWidth >= 768;
      map.flyToBounds(bounds, {
        paddingTopLeft: isDesktop ? [440, 140] : [30, 200],
        paddingBottomRight: isDesktop ? [40, 40] : [30, Math.round(window.innerHeight * 0.4) + 20],
        maxZoom: 18,
        duration: 1.2,
      });
    }
  }, [map, bounds]);

  return null;
}

function MapClickHandler({
  onSelect,
}: {
  onSelect: (position: { latitude: number; longitude: number }) => void;
}) {
  useMapEvents({
    click(event) {
      onSelect({ latitude: event.latlng.lat, longitude: event.latlng.lng });
    },
  });

  return null;
}


/**
 * - "consultazione": pagina iniziale per VVFF, visitatori e chiunque consulti. Solo idranti
 *   funzionanti, idranti vicini e scheda di dettaglio; nessuna modifica.
 * - "operativa": dentro il pannello di controllo. Tutti gli idranti colorati per stato,
 *   ricerca, nuovo idrante.
 */
export default function HydrantMap({ mode = "consultazione" }: { mode?: "consultazione" | "operativa" }) {
  const isOperativa = mode === "operativa";
  const [hydrants, setHydrants] = useState<Hydrant[]>([]);
  const [showSplash, setShowSplash] = useState(true);
  const [draftPosition, setDraftPosition] = useState<{
    latitude: number;
    longitude: number;
    accuracy?: number;
  } | null>(null);
  const [userPosition, setUserPosition] = useState<{
    latitude: number;
    longitude: number;
    accuracy?: number;
  } | null>(null);
  const [form, setForm] = useState<HydrantFormState>(emptyForm);
  const [isSaving, setIsSaving] = useState(false);
  const [message, setMessage] = useState("Tocca la mappa per censire un idrante.");
  const [loadError, setLoadError] = useState<string | null>(null);
  
  const [mapBounds, setMapBounds] = useState<L.LatLngBoundsExpression | null>(null);
  const [municipalityId, setMunicipalityId] = useState<string | null>(null);
  const [currentMunicipality, setCurrentMunicipality] = useState<string | null>(null);
  const [currentProvince, setCurrentProvince] = useState<string>("");
  const [isAdmin, setIsAdmin] = useState(false);
  /** Nome di chi è collegato, salvato su schede e interventi per la tracciabilità */
  const [currentUserName, setCurrentUserName] = useState<string | null>(null);
  /** Idrante salvato che si sta modificando (null = nuovo inserimento) */
  const [editingHydrant, setEditingHydrant] = useState<Hydrant | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  /** true = modalità sola lettura (VVFF / consultazione / anonimo) */
  const [isReadOnly, setIsReadOnly] = useState(false);
  /** true = scheda dettaglio aperta dalla lista "Idranti Vicini" */
  const [fromClosestList, setFromClosestList] = useState(false);
  const router = useRouter();
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [selectedHydrant, setSelectedHydrant] = useState<Hydrant | null>(null);
  const [isClosestListOpen, setIsClosestListOpen] = useState(false);
  const [closestHydrantsList, setClosestHydrantsList] = useState<(Hydrant & { distance: number })[]>([]);
  const [fileRavvicinata, setFileRavvicinata] = useState<File | null>(null);
  const [filePanoramica, setFilePanoramica] = useState<File | null>(null);
  const [filePozzetto, setFilePozzetto] = useState<File | null>(null);
  const [previewRavvicinata, setPreviewRavvicinata] = useState<string | null>(null);
  const [previewPanoramica, setPreviewPanoramica] = useState<string | null>(null);
  const [previewPozzetto, setPreviewPozzetto] = useState<string | null>(null);
  const [panoramicaVerticale, setPanoramicaVerticale] = useState(false);
  /** Foto aperta a schermo intero (null = chiusa) */
  const [zoomImage, setZoomImage] = useState<string | null>(null);
  const inputRavvicinataRef = useRef<HTMLInputElement>(null);
  const inputPanoramicaRef = useRef<HTMLInputElement>(null);
  const inputPozzettoRef = useRef<HTMLInputElement>(null);

  // Ricerca e filtro stato
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<HydrantStatus | "">(isOperativa ? "" : "Funzionante");
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [municipalitiesFilterList, setMunicipalitiesFilterList] = useState<{id: string, name: string}[]>([]);
  // Comune rilevato dalla posizione, se corrisponde a uno dei comuni registrati
  const matchedMunicipality = useMemo(() => {
    if (!currentMunicipality) return null;
    const target = normalizeMunicipalityName(currentMunicipality);
    return municipalitiesFilterList.find((m) => normalizeMunicipalityName(m.name) === target) ?? null;
  }, [currentMunicipality, municipalitiesFilterList]);
  // Chi ha un comune nel profilo salva sempre lì; il superadmin usa il comune rilevato
  const resolvedMunicipalityId = municipalityId ?? matchedMunicipality?.id ?? null;
  const [selectedMunicipalityFilter, setSelectedMunicipalityFilter] = useState<string>("all");

  const stats = useMemo(
    () => ({
      total: hydrants.length,
      working: hydrants.filter((hydrant) => hydrant.status === "Funzionante").length,
      broken: hydrants.filter((hydrant) => hydrant.status === "Non funzionante").length,
      review: hydrants.filter((hydrant) => hydrant.status === "Da verificare").length,
    }),
    [hydrants],
  );

  const filteredHydrants = useMemo(() => {
    return hydrants.filter((h) => {
      // In modalità sola lettura (VVFF), mostrare SOLO idranti Funzionanti
      if (isReadOnly && h.status !== "Funzionante") return false;
      const matchesStatus = statusFilter === "" || h.status === statusFilter;
      const matchesMun = selectedMunicipalityFilter === "all" || h.municipality_id === selectedMunicipalityFilter;
      const q = searchQuery.toLowerCase().trim();
      const matchesSearch =
        q === "" ||
        (h.code && h.code.toLowerCase().includes(q)) ||
        (h.street && h.street.toLowerCase().includes(q)) ||
        (h.street_number && h.street_number.toLowerCase().includes(q));
      return matchesStatus && matchesMun && matchesSearch;
    });
  }, [hydrants, searchQuery, statusFilter, selectedMunicipalityFilter, isReadOnly]);

  useEffect(() => {
    const timer = setTimeout(() => setShowSplash(false), 2000);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!userPosition) return;
    const { latitude, longitude } = userPosition;
    async function reverseGeocodeUser() {
      try {
        const response = await fetch(
          `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latitude}&lon=${longitude}`
        );
        if (response.ok) {
          const data = await response.json();
          if (data && data.address) {
            const address = data.address;
            const municipality = address.city || address.town || address.village || address.hamlet || address.municipality || "";
            if (municipality) {
              setCurrentMunicipality(municipality);
            }
            const province = address.county || address.state_district || "";
            if (province) {
              setCurrentProvince(province);
            }
          }
        }
      } catch (error) {
        console.error("Errore nel reverse geocoding della posizione utente:", error);
      }
    }
    reverseGeocodeUser();
  }, [userPosition]);

  useEffect(() => {
    if (!navigator.geolocation) {
      setMessage("Geolocalizzazione non disponibile su questo dispositivo.");
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        setUserPosition({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracy: position.coords.accuracy,
        });
        setMessage("Posizione rilevata. Premi Nuovo idrante qui per aprire la scheda.");
      },
      () => {
        setMessage("Posizione non autorizzata. La mappa resta navigabile manualmente.");
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  }, []);

  useEffect(() => {
    async function loadHydrants() {
      if (!supabase) {
        setLoadError("Configura Supabase per leggere e salvare gli idranti.");
        return;
      }

      let loadedMunicipalityId = null;

      try {
        const userRoleLocal = window.localStorage.getItem("userRole");
        if (userRoleLocal === "visitor") {
          setIsAdmin(false);
          setCanEdit(false);
          setIsReadOnly(true);
        }
        // Gli operatori di campo hanno ora una vera sessione Supabase:
        // ruolo e comune vengono letti dal profilo qui sotto.
      } catch(e) {}

      if (!loadedMunicipalityId) {
        const { data: sessionData } = await supabase.auth.getSession();
        if (sessionData?.session?.user?.id) {
          const { data: profile } = await supabase
            .from("profiles")
            .select("municipality_id, role, full_name, email")
            .eq("id", sessionData.session.user.id)
            .single();
          setCurrentUserName(profile?.full_name || profile?.email || null);
          if (profile?.municipality_id) {
            loadedMunicipalityId = profile.municipality_id;
            setMunicipalityId(loadedMunicipalityId);
          }
          const role = profile?.role;
          if (role === "referent" || role === "superadmin" || role === "admin_ente") {
            setIsAdmin(true);
            setCanEdit(true);
            setIsReadOnly(false);
          } else if (role === "operator") {
            // Operatori autenticati: possono modificare ma non gestire l'ente
            setIsAdmin(false);
            setCanEdit(true);
            setIsReadOnly(false);
          } else if (role === "vvff" || role === "consultazione") {
            // Vista sola lettura VVFF / Consultazione
            setIsAdmin(false);
            setCanEdit(false);
            setIsReadOnly(true);
          } else {
            // Ruolo sconosciuto o assente → sola lettura
            setIsAdmin(false);
            setCanEdit(false);
            setIsReadOnly(true);
          }
        }
      }

      // La mappa di consultazione è sempre in sola lettura, qualunque sia il ruolo:
      // modifiche e nuovi idranti si fanno dalla mappa operativa del pannello.
      if (!isOperativa) {
        setCanEdit(false);
        setIsReadOnly(true);
      }

      let query = supabase.from("hydrants").select("*").order("created_at", { ascending: false });
      
      if (loadedMunicipalityId) {
        query = query.eq("municipality_id", loadedMunicipalityId);
      }

      const { data, error } = await query;

      const { data: muns } = await supabase.from("municipalities").select("id, name").order("name");
      if (muns) setMunicipalitiesFilterList(muns);

      if (error) {
        setLoadError(error.message);
        return;
      }

      setHydrants((data ?? []) as Hydrant[]);
    }

    loadHydrants();
  }, []);

  const isAnyModalOpen = !!(selectedHydrant || isDrawerOpen || isClosestListOpen || draftPosition);
  const wasModalOpen = useRef(false);
  const isClosingByPopState = useRef(false);
  
  const closeAllModals = useCallback(() => {
    setSelectedHydrant(null);
    setIsDrawerOpen(false);
    setIsClosestListOpen(false);
    setDraftPosition(null);
    setFromClosestList(false);
  }, []);

  // Gestione Tasto ESC
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isAnyModalOpen) {
        e.preventDefault();
        e.stopPropagation();
        closeAllModals();
        // Popping the dummy state added when modal opened
        window.history.back();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isAnyModalOpen, closeAllModals]);

  // Gestione Tasto Indietro del Browser (Storia)
  useEffect(() => {
    if (isAnyModalOpen && !wasModalOpen.current) {
      // Quando apriamo una modal, aggiungiamo uno stato fittizio
      window.history.pushState({ modalOpen: true }, "");
      wasModalOpen.current = true;
    } else if (!isAnyModalOpen && wasModalOpen.current) {
      // Se si chiude la modal (es. click sulla X), andiamo indietro nella history per rimuovere il dummy state
      // SOLO SE non stiamo già chiudendo a causa di un popstate!
      if (!isClosingByPopState.current) {
        window.history.back();
      }
      wasModalOpen.current = false;
      isClosingByPopState.current = false; // reset
    }
    
    const handlePopState = (e: PopStateEvent) => {
      if (wasModalOpen.current) {
        // L'utente ha premuto Indietro sulla modale
        isClosingByPopState.current = true;
        closeAllModals();
      }
    };

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [isAnyModalOpen, closeAllModals]);

  function locateUser() {
    if (!navigator.geolocation) {
      setMessage("Geolocalizzazione non disponibile.");
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        setUserPosition({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracy: position.coords.accuracy,
        });
        setMessage("Mappa centrata sulla posizione corrente.");
      },
      () => setMessage("Impossibile leggere la posizione corrente."),
      { enableHighAccuracy: true, timeout: 8000 },
    );
  }

  async function fetchAddress(lat: number, lon: number) {
    try {
      const response = await fetch(
        `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lon}`
      );
      const data = await response.json();
      
      const comune = data.address?.city || data.address?.town || data.address?.village || data.address?.municipality || "";
      const frazione = data.address?.hamlet || data.address?.suburb || "";
      const strada = data.address?.road || data.address?.pedestrian || "";
      const civico = data.address?.house_number || "";
      const provinciaStr = data.address?.county || data.address?.province || "";

      setForm((prev) => ({
        ...prev,
        hamlet: frazione,
        street: strada,
        street_number: civico,
      }));
      
      setCurrentMunicipality(comune || "Comune non rilevato");
      setCurrentProvince(provinciaStr);
      setMessage("Indirizzo recuperato con successo.");
    } catch (error) {
      console.error("Reverse geocoding error:", error);
      setMessage("Impossibile recuperare l'indirizzo. Inserisci i dati manualmente.");
    }
  }

  /** Apre il modulo precompilato con i dati di un idrante salvato; il punto giallo si può trascinare per correggere la posizione. */
  function startEditHydrant(h: Hydrant) {
    setEditingHydrant(h);
    setForm(formFromHydrant(h));
    setFileRavvicinata(null);
    setFilePanoramica(null);
    setFilePozzetto(null);
    setPreviewPanoramica(h.photo_url);
    setPreviewRavvicinata(h.closeup_photo_url ?? null);
    setPreviewPozzetto(h.pit_photo_url ?? null);
    setCurrentMunicipality(municipalitiesFilterList.find((m) => m.id === h.municipality_id)?.name ?? null);
    setSelectedHydrant(null);
    setFromClosestList(false);
    setDraftPosition({ latitude: h.latitude, longitude: h.longitude });
    setIsDrawerOpen(true);
    setMessage("Modifica i dati e premi Salva modifiche. Trascina il punto giallo per spostare l'idrante.");
  }

  // Chiudendo il modulo (Annulla, Indietro, Esc) si esce anche dalla modifica
  useEffect(() => {
    if (draftPosition || !editingHydrant) return;
    setEditingHydrant(null);
    setForm(emptyForm);
    setPreviewPanoramica(null);
    setPreviewRavvicinata(null);
    setPreviewPozzetto(null);
  }, [draftPosition, editingHydrant]);

  function handleNuovoIdrante() {
    if (!navigator.geolocation) {
      setMessage("Geolocalizzazione non supportata.");
      setIsDrawerOpen(true);
      return;
    }

    setMessage("Rilevamento posizione GPS in corso...");
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const coords = { latitude: position.coords.latitude, longitude: position.coords.longitude };
        setUserPosition({ ...coords, accuracy: position.coords.accuracy });
        setDraftPosition(coords);
        setIsDrawerOpen(true);
        fetchAddress(coords.latitude, coords.longitude);
      },
      (error) => {
        console.warn("Errore GPS:", error);
        setMessage("Errore GPS. Tocca la mappa per inserire manualmente.");
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  }

  async function correctDraftPosition(position: { latitude: number; longitude: number }) {
    setDraftPosition(position);
    setIsDrawerOpen(true);
    setMessage("Posizione impostata. Recupero indirizzo...");
    fetchAddress(position.latitude, position.longitude);
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!draftPosition) {
      setMessage("Seleziona prima un punto sulla mappa.");
      return;
    }

    if (!form.street.trim()) {
      setMessage("Inserisci la via.");
      return;
    }

    if (!supabase) {
      setMessage("Supabase non configurato: aggiungi le variabili ambiente.");
      return;
    }

    // BYPASS TOTALE campi colonna: se l'idrante è a sottosuolo, azzera in anticipo
    // tutti i campi specifici della colonna così nessun controllo successivo li vede.
    const isSubmitSottosuolo = String(form.type || "").trim().toLowerCase() === "sottosuolo";
    console.log("[IDRANTYA] handleSubmit avvio - type:", JSON.stringify(form.type), "| isSubmitSottosuolo:", isSubmitSottosuolo);
    if (isSubmitSottosuolo) {
      // Sovrascriviamo direttamente i valori dei campi colonna nel form ref locale
      // (non serve setForm async qui, lavoriamo sul valore al momento dell'invio)
      form.uni45Count = 0;
      form.uni70Count = 0;
      form.caps_status = null;
      form.missingCaps = 0;
      form.chains_status = null;
      form.missingChains = 0;
      form.cappellotto_status = null;
      form.needs_painting = false;
      
      // Valori per i campi nascosti nel modulo sottosuolo
      // (in modifica si conservano quelli già salvati)
      form.status = editingHydrant?.status ?? "Funzionante";
      form.condition = editingHydrant?.condition ?? "DISCRETO";
      form.sign_present = editingHydrant?.sign_present ?? false;
      form.notes = editingHydrant?.notes ?? "";
      form.has_pit = editingHydrant?.has_pit ?? true;
      form.pit_status = editingHydrant?.pit_status ?? "apre_facilmente";
    }

    setIsSaving(true);
    setMessage("Salvataggio scheda tecnica...");

    try {
      // In modifica le foto già salvate restano, a meno che non se ne scatti una nuova
      let photoUrl: string | null = editingHydrant?.photo_url ?? null;
      let pitPhotoUrl: string | null = editingHydrant?.pit_photo_url ?? null;
      let closeupPhotoUrl: string | null = editingHydrant?.closeup_photo_url ?? null;

      // 1. Upload delle foto (con Promise.all per parallelismo)
      const filesToUpload = [];
      if (filePanoramica) filesToUpload.push({ type: 'panoramica', file: filePanoramica });
      if (fileRavvicinata) filesToUpload.push({ type: 'ravvicinata', file: fileRavvicinata });
      if (filePozzetto) filesToUpload.push({ type: 'pozzetto', file: filePozzetto });

      if (filesToUpload.length > 0) {
        setMessage(`Caricamento immagini in corso... (0/${filesToUpload.length})`);
        
        let uploadedCount = 0;
        
        const uploadPromises = filesToUpload.map(async (item) => {
          const url = await uploadHydrantPhoto(item.file, `foto ${item.type}`);
          uploadedCount++;
          setMessage(`Caricamento immagini in corso... (${uploadedCount}/${filesToUpload.length})`);
          return { type: item.type, url };
        });

        // Se un solo upload fallisce, catch cattura l'eccezione, interrompendo prima dell'INSERT
        const results = await Promise.all(uploadPromises);
        
        for (const res of results) {
          if (res.type === 'panoramica') photoUrl = res.url;
          else if (res.type === 'pozzetto') pitPhotoUrl = res.url;
          else if (res.type === 'ravvicinata') closeupPhotoUrl = res.url;
        }
      }

      setMessage("Salvataggio scheda tecnica nel database...");

      // 2. Salvataggio record idrante
      const isSottosuolo = String(form.type || "").trim().toLowerCase() === "sottosuolo";
      console.log("[IDRANTYA] handleSubmit - form.type:", JSON.stringify(form.type), "| isSottosuolo:", isSottosuolo);
      let calculatedDn = "";
      if (!isSottosuolo) {
        if (form.uni45Count > 0) calculatedDn += `UNI 45 (${form.uni45Count}) `;
        if (form.uni70Count > 0) calculatedDn += `UNI 70 (${form.uni70Count})`;
        calculatedDn = calculatedDn.trim();
      }

      const payload = {
        type: form.type,
        status: form.status,
        condition: form.condition,
        dn: calculatedDn || null,
        caps_present: isSottosuolo ? true : (form.caps_status === "OK" ? true : form.caps_status === "KO" ? false : null),
        caps_quantity: isSottosuolo ? 0 : (form.missingCaps ?? null),
        chains_present: isSottosuolo ? true : (form.chains_status === "OK" ? true : form.chains_status === "KO" ? false : null),
        chains_quantity: isSottosuolo ? 0 : (form.missingChains ?? null),
        notes: form.notes.trim() || null,
        latitude: draftPosition.latitude,
        longitude: draftPosition.longitude,
        // In modifica il comune resta quello dell'idrante (se mancava, si assegna quello dell'utente o quello rilevato)
        municipality_id: editingHydrant ? (editingHydrant.municipality_id ?? resolvedMunicipalityId) : resolvedMunicipalityId,
        hamlet: null,
        street: form.street.trim() || null,
        street_number: form.street_number.trim() || null,
        connections: form.connections,
        sign_present: form.sign_present,
        accessibility: form.accessibility || null,
        photo_url: photoUrl,
        closeup_photo_url: closeupPhotoUrl,
        code: form.code.trim() || null,
        has_pit: form.has_pit,
        pit_status: form.pit_status,
        needs_painting: isSottosuolo ? false : form.needs_painting,
        pit_photo_url: pitPhotoUrl,
        cappellotto_status: isSottosuolo ? "integro" : form.cappellotto_status,
        water_leak: form.water_leak ?? false,
      };

      const { data: savedHydrant, error: saveError } = editingHydrant
        ? await supabase
            .from("hydrants")
            .update({ ...payload, updated_by_name: currentUserName })
            .eq("id", editingHydrant.id)
            .select("*")
            .single()
        : await supabase
            .from("hydrants")
            .insert({ ...payload, created_by_name: currentUserName })
            .select("*")
            .single();

      if (saveError) {
        console.error("[IDRANTYA] Errore salvataggio:", saveError);
        throw new Error(`Errore DB: ${saveError.message} (code: ${saveError.code})`);
      }

      const wasEditing = !!editingHydrant;

      // 4. Aggiorna UI e resetta form
      setHydrants((current) =>
        wasEditing
          ? current.map((h) => (h.id === savedHydrant.id ? (savedHydrant as Hydrant) : h))
          : [savedHydrant as Hydrant, ...current],
      );
      setEditingHydrant(null);
      setDraftPosition(null);
      setIsDrawerOpen(false);
      setForm(emptyForm);
      setCurrentMunicipality(null);
      setCurrentProvince("");

      // Clear file inputs state
      setFileRavvicinata(null);
      setFilePanoramica(null);
      setFilePozzetto(null);
      setPreviewRavvicinata(null);
      setPreviewPanoramica(null);
      setPreviewPozzetto(null);
      setPanoramicaVerticale(false);

      setMessage(wasEditing ? "✅ Modifiche salvate!" : "✅ Idrante salvato con successo!");
      setTimeout(() => {
        setMessage("Tocca la mappa per censire un nuovo idrante.");
      }, 4000);
    } catch (error) {
      const msg = error instanceof Error ? error.message : JSON.stringify(error);
      console.error("[IDRANTYA] Errore salvataggio Supabase:", error);
      console.error("[IDRANTYA] Messaggio errore:", msg);
      // Alert visibile su mobile per debug immediato
      alert("❌ Errore durante il salvataggio:\n\n" + msg);
      setMessage("Salvataggio non riuscito: " + msg);
    } finally {
      setIsSaving(false);
    }
  }

  function calculateDistanceHaversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371e3; // Raggio terrestre in metri
    const phi1 = (lat1 * Math.PI) / 180;
    const phi2 = (lat2 * Math.PI) / 180;
    const deltaPhi = ((lat2 - lat1) * Math.PI) / 180;
    const deltaLambda = ((lon2 - lon1) * Math.PI) / 180;

    const a = Math.sin(deltaPhi / 2) * Math.sin(deltaPhi / 2) +
              Math.cos(phi1) * Math.cos(phi2) *
              Math.sin(deltaLambda / 2) * Math.sin(deltaLambda / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    return R * c;
  }

  function formatFullAddress(h: Hydrant): string {
    const street = h.street?.trim() || "";
    const streetNumber = h.street_number?.trim() || "";
    const streetPart = [street, streetNumber].filter(Boolean).join(" ");

    const munName = municipalitiesFilterList.find((m) => m.id === h.municipality_id)?.name || (h as any).municipality_name || "";
    const hamletPart = h.hamlet?.trim() || "";

    let comunePart = "";
    if (hamletPart && munName) {
      if (hamletPart.toLowerCase().includes(munName.toLowerCase())) {
        comunePart = hamletPart;
      } else {
        comunePart = `${hamletPart}, ${munName}`;
      }
    } else {
      comunePart = hamletPart || munName || currentMunicipality || "";
    }

    if (streetPart && comunePart) {
      return `${streetPart}, ${comunePart}`;
    }
    return streetPart || comunePart || "Indirizzo non specificato";
  }

  function checkVehicleAccessibility(accessibility?: string | null): { isAccessible: boolean; text: string; details?: string } {
    if (!accessibility) {
      return { isAccessible: false, text: "ACCESSO LIMITATO", details: "Non specificato" };
    }

    const clean = accessibility.trim().toLowerCase();

    if (clean.includes("mezzi leggeri")) {
      return { isAccessible: false, text: "🚫 SOLO MEZZI LEGGERI", details: accessibility };
    }

    if (
      clean.includes("tutti i mezzi") ||
      clean.includes("camion") ||
      clean.includes("cisterna") ||
      clean.includes("4 assi") ||
      clean.includes("3,5") ||
      clean === "sì" ||
      clean === "si" ||
      clean === "true" ||
      clean.startsWith("accessibile a") ||
      clean === "accessibile"
    ) {
      return { isAccessible: true, text: "🚒 ACCESSIBILE A TUTTI I MEZZI", details: accessibility };
    }

    return { isAccessible: false, text: "🚫 SOLO MEZZI LEGGERI", details: accessibility };
  }

  /** Lista dei 10 idranti FUNZIONANTI più vicini (per tutti i ruoli: è la vista operativa per i VVFF) */
  function findClosestHydrants() {
    if (!userPosition) {
      setMessage("Posizione non disponibile. Premi il tasto geolocalizzazione.");
      return;
    }

    if (hydrants.length === 0) {
      setMessage("Nessun idrante sulla mappa.");
      return;
    }

    const filtered = hydrants.filter(
      (h) =>
        h.status === "Funzionante" ||
        (h.status as string)?.toLowerCase() === "funzionante" ||
        (h as any).is_working === true,
    );

    // Calcola le distanze (in metri) usando la formula di Haversine
    const withDistances = filtered.map((h) => ({
      ...h,
      distance: calculateDistanceHaversine(userPosition.latitude, userPosition.longitude, h.latitude, h.longitude),
    }));

    // Ordina per distanza e mostra i 10 più vicini
    withDistances.sort((a, b) => a.distance - b.distance);
    const closest = withDistances.slice(0, 10);
    setClosestHydrantsList(closest);

    // Inquadra la posizione dell'utente e i 5 idranti più vicini
    if (closest.length > 0) {
      setMapBounds(
        L.latLngBounds([
          [userPosition.latitude, userPosition.longitude],
          ...closest.slice(0, 5).map((h) => [h.latitude, h.longitude] as [number, number]),
        ]),
      );
    }
    setIsClosestListOpen(true);
    setDraftPosition(null);
    setIsDrawerOpen(false);
    setSelectedHydrant(null);
  }

  const isSottosuolo = String(form.type || "").trim().toLowerCase() === "sottosuolo";

  return (
    <main className="relative flex-1 w-full flex flex-col overflow-hidden bg-slate-50 text-slate-950">
      {showSplash && (
        <div className="fixed inset-0 z-[9999] flex flex-col items-center justify-center bg-red-600 animate-out fade-out duration-500 fill-mode-forwards delay-1500 text-white">
          <div className="mb-4">
            <FlameLogo size={110} />
          </div>
          <h1 className="text-5xl font-black tracking-tight drop-shadow-lg">IDRANTYA</h1>
          <p className="mt-2 text-red-200 font-medium">Caricamento mappa operativa...</p>
        </div>
      )}
      <MapContainer
        center={userPosition ? [userPosition.latitude, userPosition.longitude] : DEFAULT_CENTER}
        zoom={userPosition ? 15 : 6}
        minZoom={4}
        zoomControl={false}
        className="z-0"
      >
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        {!isReadOnly && !isClosestListOpen && <MapClickHandler onSelect={correctDraftPosition} />}
        <LocationFlyTo
          position={userPosition ? [userPosition.latitude, userPosition.longitude] : null}
        />
        <BoundsFlyTo bounds={mapBounds} />

        {userPosition && (
          <Marker position={[userPosition.latitude, userPosition.longitude]} icon={userIcon}>
            <Tooltip direction="top" offset={[0, -10]}>
              Posizione utente
            </Tooltip>
          </Marker>
        )}

        {draftPosition && (
          <Marker 
            position={[draftPosition.latitude, draftPosition.longitude]} 
            icon={draftIcon}
            draggable={true}
            eventHandlers={{
              dragstart: () => {
                setMessage("Trascina il pin nella posizione esatta...");
              },
              drag: (e) => {
                const pos = e.target.getLatLng();
                setDraftPosition((prev) => prev ? { ...prev, latitude: pos.lat, longitude: pos.lng } : null);
              },
              dragend: (e) => {
                const marker = e.target;
                const pos = marker.getLatLng();
                setDraftPosition((prev) => prev ? { ...prev, latitude: pos.lat, longitude: pos.lng, accuracy: undefined } : null);
                fetchAddress(pos.lat, pos.lng);
                setMessage("Posizione aggiornata. Recupero indirizzo...");
              }
            }}
          >
            <Tooltip permanent direction="top" className="font-bold">
              📍 Trascina per posizionare
            </Tooltip>
          </Marker>
        )}

        {filteredHydrants.filter((h) => h.id !== editingHydrant?.id).map((hydrant) => {
          const closestRank = isClosestListOpen ? closestHydrantsList.findIndex((h) => h.id === hydrant.id) + 1 : 0;
          return (
          <Marker
            key={hydrant.id}
            position={[hydrant.latitude, hydrant.longitude]}
            icon={hydrantTypeIcon(hydrant.type, closestRank > 0, isOperativa ? hydrant.status : null)}
            zIndexOffset={closestRank > 0 ? 1000 - closestRank : 0}
            eventHandlers={{
              click: () => {
                setFromClosestList(false);
                setSelectedHydrant(hydrant);
              }
            }}
          >
            <Tooltip direction="top" offset={[0, -24]}>
              {hydrant.code} - {STATUS_LABELS[hydrant.status]}
            </Tooltip>
          </Marker>
          );
        })}

        {filteredHydrants.map((hydrant) => {
          const isClosest = isClosestListOpen && closestHydrantsList.some((h) => h.id === hydrant.id);
          const statusColor =
            hydrant.status === "Non funzionante" ? "#e11d48"
            : hydrant.status === "Da verificare" ? "#f59e0b"
            : "#10b981"; // Funzionante
          return (
            <CircleMarker
              key={`${hydrant.id}-range`}
              center={[hydrant.latitude, hydrant.longitude]}
              radius={isClosest ? 20 : 10}
              pathOptions={{
                color: isClosest ? "#06b6d4" : statusColor,
                fillOpacity: isClosest ? 0.3 : 0.1,
                weight: isClosest ? 2 : 1,
              }}
            />
          );
        })}
      </MapContainer>

      {/* ── TOP BAR ── Logo + Idranti Vicini + Cerca + Filtri */}
      {/* Da computer il modulo sta a destra: mentre è aperto la barra si nasconde per non coprirlo */}
      <section className={`pointer-events-none absolute inset-x-0 top-0 z-[500] flex flex-col items-center gap-2 p-3 ${isDrawerOpen || draftPosition ? "md:hidden" : ""}`}>

        {/* Riga 1: Idranti Vicini | Cerca | Localizza (il logo è nella barra in alto) */}
        <div className="pointer-events-auto flex w-full max-w-xl items-center gap-2 rounded-2xl border border-white/60 bg-white/90 px-3 py-2.5 shadow-xl shadow-slate-900/10 backdrop-blur-xl">
          <span className="sr-only">{message}</span>

          {/* Idranti Vicini — MOLTO grande e prominente */}
          <button
            type="button"
            onClick={() => findClosestHydrants()}
            disabled={!userPosition || hydrants.length === 0}
            className="flex min-w-0 flex-1 items-center justify-center gap-2 sm:gap-3 rounded-2xl border-3 border-red-400 bg-gradient-to-r from-red-600 to-rose-700 px-3 sm:px-6 py-3 sm:py-4 text-lg sm:text-2xl font-black leading-tight tracking-wide text-white shadow-xl shadow-red-600/40 transition-all hover:from-red-700 hover:to-rose-800 active:scale-95 disabled:pointer-events-none disabled:opacity-40 animate-pulse"
          >
            <LocateFixed size={32} aria-hidden="true" className="hidden sm:block" />
            🚒 IDRANTI VICINI
          </button>

          {/* Ricerca idranti: solo nella mappa operativa del pannello */}
          {isOperativa && (
            <button
              type="button"
              onClick={() => setIsSearchOpen(prev => !prev)}
              className={`flex h-14 shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl border px-2.5 transition-all active:scale-95 ${isSearchOpen ? "border-blue-400 bg-blue-50 text-blue-700" : "border-slate-200 bg-white text-slate-600 hover:border-blue-300 hover:text-blue-600"}`}
              aria-label="Ricerca idranti"
            >
              <Search size={20} aria-hidden="true" />
              <span className="text-[10px] font-black uppercase leading-none">Ricerca</span>
            </button>
          )}

          {/* Localizza: riporta la mappa sulla propria posizione */}
          <button
            type="button"
            onClick={locateUser}
            className="flex h-14 shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl border border-slate-200 bg-white px-2.5 text-slate-600 shadow-sm transition-all hover:border-blue-300 hover:text-blue-600 active:scale-95"
            aria-label="Centra la mappa sulla mia posizione"
          >
            <Crosshair size={20} aria-hidden="true" />
            <span className="text-[10px] font-black uppercase leading-none">Dove sono</span>
          </button>
        </div>

        {/* Riga 2: Pannello Cerca + Filtri (appare quando isSearchOpen) */}
        {/* Legenda della mappa operativa */}
        {isOperativa && !isSearchOpen && (
          <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-x-3 gap-y-1 rounded-xl border border-white/60 bg-white/90 px-3 py-1.5 text-[11px] font-bold text-slate-700 shadow-md backdrop-blur-xl">
            <span className="flex items-center gap-1"><span className="h-3 w-3 rounded-full bg-emerald-500" />Funzionante</span>
            <span className="flex items-center gap-1"><span className="h-3 w-3 rounded-full bg-orange-500" />Da verificare</span>
            <span className="flex items-center gap-1"><span className="h-3 w-3 rounded-full bg-rose-600" />Non funzionante</span>
            <span className="text-slate-400">|</span>
            <span>● goccia = colonna</span>
            <span>◆ rombo = sottosuolo</span>
          </div>
        )}

        {isOperativa && isSearchOpen && (
          <div className="pointer-events-auto w-full max-w-xl animate-in fade-in slide-in-from-top-2 duration-200">
            <div className="rounded-2xl border border-white/60 bg-white/95 px-3 py-3 shadow-xl shadow-slate-900/10 backdrop-blur-xl space-y-2">
              {/* Campo di testo ricerca */}
              <div className="relative flex items-center">
                <Search size={16} className="absolute left-3 text-slate-400 pointer-events-none" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="Cerca per codice o via..."
                  className="h-10 w-full rounded-lg border border-slate-300 bg-slate-50 pl-9 pr-4 text-sm outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    className="absolute right-2 grid h-6 w-6 place-items-center rounded text-slate-400 hover:text-slate-700"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>

              {/* Filtro Comune (solo per Admin) */}
              {municipalitiesFilterList.length > 0 && (
                <div className="relative">
                  <select
                    value={selectedMunicipalityFilter}
                    onChange={(e) => setSelectedMunicipalityFilter(e.target.value)}
                    className="h-10 w-full rounded-lg border border-slate-300 bg-slate-50 px-3 text-sm font-semibold text-slate-800 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 appearance-none"
                  >
                    <option value="all">Tutti i Comuni</option>
                    {municipalitiesFilterList.map(m => (
                      <option key={m.id} value={m.id}>{m.name}</option>
                    ))}
                  </select>
                  <ChevronDown size={16} className="absolute right-3 top-3 text-slate-400 pointer-events-none" />
                </div>
              )}

              {/* Filtri stato */}
              <div className="flex flex-wrap gap-2">
                {([
                  { label: "Tutti", value: "" as const, cls: "bg-slate-100 text-slate-700 border-slate-300 hover:bg-slate-200" },
                  { label: "✅ Funzionante", value: "Funzionante" as const, cls: "bg-emerald-50 text-emerald-700 border-emerald-300 hover:bg-emerald-100" },
                  { label: "❌ Non funz.", value: "Non funzionante" as const, cls: "bg-rose-50 text-rose-700 border-rose-300 hover:bg-rose-100" },
                  { label: "⚠️ Da verificare", value: "Da verificare" as const, cls: "bg-amber-50 text-amber-700 border-amber-300 hover:bg-amber-100" },
                ] as const).map(({ label, value, cls }) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setStatusFilter(value)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-bold transition-all active:scale-95 ${cls} ${statusFilter === value ? "ring-2 ring-offset-1 ring-blue-500 scale-[1.05]" : ""}`}
                  >
                    {label} {value !== "" ? `(${stats[value === "Funzionante" ? "working" : value === "Non funzionante" ? "broken" : "review"]})` : `(${stats.total})`}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </section>



      {!isReadOnly && (
      <aside className={`absolute inset-x-0 bottom-0 z-[450] max-h-[90vh] flex flex-col rounded-t-3xl border-t border-slate-200/80 bg-slate-50 shadow-[0_-12px_40px_rgb(0,0,0,0.15)] md:inset-y-4 md:left-auto md:right-4 md:max-h-none md:w-[460px] md:rounded-2xl md:border md:border-slate-200 md:shadow-2xl transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] md:translate-y-0 ${isDrawerOpen ? "translate-y-0" : "translate-y-[calc(100%-80px)]"} ${!isDrawerOpen && !draftPosition ? "md:hidden" : ""}`}>
        <DrawerHandle isOpen={isDrawerOpen} onToggle={() => setIsDrawerOpen(prev => !prev)}>
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-br from-blue-600 to-indigo-700 text-white shadow-md shadow-blue-600/20">
                <MapPinPlus size={16} aria-hidden="true" />
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Catasto operativo</p>
                <h2 className="text-base font-bold text-slate-900">
                  {editingHydrant ? `Modifica idrante ${editingHydrant.code || ""}`.trim() : "Scheda tecnica"}
                </h2>
                <p className="text-xs font-semibold text-blue-700 mt-0.5">
                  {currentMunicipality ? `Comune di ${currentMunicipality}` : "Ricerca Comune..."}
                </p>
              </div>
            </div>
            {draftPosition && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setDraftPosition(null);
                  setIsDrawerOpen(false);
                }}
                className="flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-700 transition hover:bg-slate-100 active:scale-95"
                aria-label="Annulla selezione"
                title="Annulla selezione"
              >
                <ArrowLeft size={16} aria-hidden="true" />
                Annulla
              </button>
            )}
          </div>
        </DrawerHandle>

        <div className="overflow-y-auto flex-1">
          <div className="border-b border-slate-200 px-4 py-3 bg-white">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-2">
            Statistiche {currentMunicipality ? `Comune di ${currentMunicipality}` : ""}
          </p>
          <div className="grid grid-cols-2 gap-2 min-[380px]:grid-cols-4">
            <Stat icon={<Database size={16} />} label="Totale idranti" value={stats.total} />
            <Stat icon={<ShieldCheck size={16} />} label="Funzionanti" value={stats.working} />
            <Stat icon={<X size={16} />} label="Non funzionanti" value={stats.broken} />
            <Stat icon={<Crosshair size={16} />} label="Da verificare" value={stats.review} />
          </div>
        </div>

        {!isSupabaseConfigured && (
          <div className="mx-4 mt-4 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Supabase non configurato. Crea un file .env.local con URL e chiave anonima.
          </div>
        )}

        {loadError && isSupabaseConfigured && (
          <div className="mx-4 mt-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
            {loadError}
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate className="space-y-4 px-4 py-4">
          <div className="rounded-xl border border-slate-200 bg-white px-4 py-4 shadow-sm">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-700">
                <MapPinPlus size={16} aria-hidden="true" />
                Posizione GPS
              </div>
              {userPosition && (
                <button
                  type="button"
                  onClick={() => {
                    const coords = { latitude: userPosition.latitude, longitude: userPosition.longitude, accuracy: userPosition.accuracy };
                    setDraftPosition(coords);
                    fetchAddress(coords.latitude, coords.longitude);
                  }}
                  className="flex items-center gap-1.5 rounded-lg bg-blue-50 border border-blue-200 px-3 py-1.5 text-xs font-bold text-blue-700 transition hover:bg-blue-100 active:scale-95"
                >
                  📍 Ripristina da GPS
                </button>
              )}
            </div>
            <div className="mt-2 space-y-2 text-sm text-slate-950">
              {draftPosition ? (
                <>
                  <div className="flex gap-4">
                    <div>
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">Latitudine:</span>
                      <span className="font-mono">{draftPosition.latitude.toFixed(6)}</span>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">Longitudine:</span>
                      <span className="font-mono">{draftPosition.longitude.toFixed(6)}</span>
                    </div>
                    {draftPosition.accuracy && (
                      <div>
                        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">Precisione:</span>
                        <span>±{Math.round(draftPosition.accuracy)} m</span>
                      </div>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-400 italic">💡 Trascina il pin sulla mappa per correggere la posizione</p>
                </>
              ) : (
                <p className="text-slate-500 italic">Acquisizione posizione in corso...</p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 border-t border-slate-200 pt-6">
            <h3 className="text-sm font-semibold text-slate-800 flex items-center">
              <span className="flex items-center justify-center w-6 h-6 rounded-full bg-blue-100 text-blue-600 mr-2 text-xs">2</span>
              Identificazione
            </h3>

            <div className="grid grid-cols-1 gap-5">
              <div className="grid grid-cols-3 gap-4">
                <div className="col-span-2">
                  <Field label="Comune">
                    <input
                      value={currentMunicipality || ""}
                      onChange={(event) => setCurrentMunicipality(event.target.value)}
                      placeholder="Ricerca Comune..."
                      className="h-12 w-full rounded-lg border border-slate-300 bg-slate-50 px-4 text-base outline-none transition focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
                    />
                    {!municipalityId && currentMunicipality && !(editingHydrant?.municipality_id) && (
                      matchedMunicipality ? (
                        <p className="mt-1 text-xs font-semibold text-emerald-700">✓ Collegato al comune registrato {matchedMunicipality.name}</p>
                      ) : (
                        <p className="mt-1 text-xs font-semibold text-amber-700">
                          ⚠️ Comune non presente tra quelli registrati: l&apos;idrante verrà salvato senza comune.
                        </p>
                      )
                    )}
                  </Field>
                </div>
                <div className="col-span-1">
                  <Field label="Provincia">
                    <input
                      value={currentProvince}
                      onChange={(event) => setCurrentProvince(event.target.value)}
                      placeholder="Es. VR"
                      className="h-12 w-full rounded-lg border border-slate-300 bg-slate-50 px-4 text-base outline-none transition focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
                    />
                  </Field>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-4">
              <div className="col-span-2">
                <Field label="Via (Codificata)">
                  <StreetCombobox
                    value={form.street}
                    onChange={(val) => setForm({ ...form, street: val })}
                    placeholder="Seleziona o digita via..."
                  />
                </Field>
              </div>
              <div className="col-span-1">
                <Field label="Civico (opz.)">
                  <input
                    value={form.street_number}
                    onChange={(event) => setForm({ ...form, street_number: event.target.value })}
                    placeholder="Es. 15/A"
                    className="h-12 w-full rounded-lg border border-slate-300 bg-slate-50 px-4 text-base outline-none transition focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
                  />
                </Field>
              </div>
            </div>
          </div>

          {/* Sezione Tipologia e Specifiche Tecniche */}
          <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-500 border-b border-slate-100 pb-2">Tipologia & Specifiche Tecniche</h3>
            
            <div className="space-y-4">
              <div>
                <label className="mb-2 block text-sm font-semibold text-slate-800">Tipo Idrante</label>
                <div className="flex flex-col gap-2 sm:flex-row sm:gap-6">
                  {["A COLONNA", "SOTTOSUOLO"].map((typeOption) => (
                    <label key={typeOption} className="flex min-h-[44px] items-center gap-3 cursor-pointer rounded-lg px-2 py-2 text-base font-medium text-slate-700 active:bg-slate-100 transition-colors">
                      <input
                        type="radio"
                        name="type"
                        value={typeOption}
                        checked={form.type === typeOption}
                        onChange={() => {
                          const isSotto = typeOption.toUpperCase() === "SOTTOSUOLO";
                          if (isSotto) {
                            setForm(prev => ({
                              ...prev,
                              type: "SOTTOSUOLO",
                              cappellotto_status: null,
                              missingCaps: 0,
                              caps_status: null,
                              chains_status: null,
                              missingChains: 0,
                              needs_painting: false,
                              uni45Count: 0,
                              uni70Count: 0,
                            }));
                          } else {
                            setForm(prev => ({
                              ...prev,
                              type: typeOption as HydrantType,
                            }));
                          }
                        }}
                        className="h-6 w-6 shrink-0 text-blue-600 focus:ring-blue-500 border-slate-300"
                      />
                      {typeOption}
                    </label>
                  ))}
                </div>
                {isSottosuolo && (
                  <div className="mt-4 flex items-center gap-3 rounded-xl border border-indigo-200 bg-indigo-50 p-4 text-indigo-900 shadow-sm animate-in fade-in slide-in-from-top-2">
                    <span className="text-3xl" aria-hidden="true">🕳️</span>
                    <div>
                      <p className="font-black tracking-wide">IDRANTE A SOTTOSUOLO</p>
                      <p className="text-sm font-medium opacity-90 mt-0.5">Compila: SI APRE (SI/NO), Accessibilità Mezzi e le 2 Foto.</p>
                    </div>
                  </div>
                )}
              </div>

              {/* Attacchi UNI (DN) e Accessori Mappa */}
              <div className="space-y-4">
                {!isSottosuolo && (
                  <div id="colonna-fields-container" className="space-y-4">
                    <div className="rounded-lg border border-slate-100 bg-slate-50/50 p-4 space-y-4">
                      <span className="block text-base font-semibold text-slate-800">Attacchi UNI</span>
                      <div className="grid grid-cols-2 gap-4">
                        <div className="flex flex-col items-center gap-2">
                          <span className="text-sm font-semibold text-slate-600">UNI 45</span>
                          <div className="flex items-center gap-3">
                            <button type="button" onClick={() => setForm(f => ({ ...f, uni45Count: Math.max(0, f.uni45Count - 1) }))} className="grid h-12 w-12 place-items-center rounded-xl border border-slate-300 bg-white text-xl font-bold text-slate-700 active:scale-95">-</button>
                            <span className="w-8 text-center text-xl font-bold">{form.uni45Count}</span>
                            <button type="button" onClick={() => setForm(f => ({ ...f, uni45Count: f.uni45Count + 1 }))} className="grid h-12 w-12 place-items-center rounded-xl border border-slate-300 bg-white text-xl font-bold text-slate-700 active:scale-95">+</button>
                          </div>
                        </div>
                        <div className="flex flex-col items-center gap-2">
                          <span className="text-sm font-semibold text-slate-600">UNI 70</span>
                          <div className="flex items-center gap-3">
                            <button type="button" onClick={() => setForm(f => ({ ...f, uni70Count: Math.max(0, f.uni70Count - 1) }))} className="grid h-12 w-12 place-items-center rounded-xl border border-slate-300 bg-white text-xl font-bold text-slate-700 active:scale-95">-</button>
                            <span className="w-8 text-center text-xl font-bold">{form.uni70Count}</span>
                            <button type="button" onClick={() => setForm(f => ({ ...f, uni70Count: f.uni70Count + 1 }))} className="grid h-12 w-12 place-items-center rounded-xl border border-slate-300 bg-white text-xl font-bold text-slate-700 active:scale-95">+</button>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="rounded-lg border border-slate-100 bg-slate-50/50 p-4 space-y-6">
                      <div>
                        <span className="block text-base font-semibold text-slate-800 mb-3">Tappi (Ciechi)</span>
                        <div className="flex flex-col gap-3">
                          <label className="flex w-full items-center justify-center gap-2 cursor-pointer rounded-xl border-2 border-slate-200 bg-white p-4 text-base font-bold text-slate-700 transition hover:border-emerald-400 has-[:checked]:border-emerald-500 has-[:checked]:bg-emerald-50 has-[:checked]:text-emerald-700">
                            <input type="radio" name="caps_status" className="hidden" checked={form.caps_status === "OK"} onChange={() => setForm({ ...form, caps_status: "OK", missingCaps: 0 })} />
                            ✓ TUTTI PRESENTI E INTEGRI
                          </label>
                          <label className="flex w-full items-center justify-center gap-2 cursor-pointer rounded-xl border-2 border-slate-200 bg-white p-4 text-base font-bold text-slate-700 transition hover:border-rose-400 has-[:checked]:border-rose-500 has-[:checked]:bg-rose-50 has-[:checked]:text-rose-700">
                            <input type="radio" name="caps_status" className="hidden" checked={form.caps_status === "KO"} onChange={() => setForm({ ...form, caps_status: "KO", missingCaps: form.missingCaps || 1 })} />
                            ❌ MANCANTI / DANNEGGIATI
                          </label>
                        </div>
                        {form.caps_status === "KO" && (
                          <div className="mt-4 flex items-center justify-between bg-rose-50 p-4 rounded-xl border border-rose-200 animate-in fade-in slide-in-from-top-2">
                            <span className="font-semibold text-rose-800">Quanti tappi mancano?</span>
                            <div className="flex gap-2">
                              {[1, 2, 3].map(num => (
                                <button key={num} type="button" onClick={() => setForm({ ...form, missingCaps: num })} className={`h-12 w-12 rounded-lg font-bold text-lg transition-colors ${form.missingCaps === num ? 'bg-rose-600 text-white shadow-md' : 'bg-white text-rose-700 border border-rose-200 hover:bg-rose-100'}`}>{num}</button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="border-t border-slate-200 pt-4">
                        <span className="block text-base font-semibold text-slate-800 mb-3">Catenelle</span>
                        <div className="flex flex-col gap-3">
                          <label className="flex w-full items-center justify-center gap-2 cursor-pointer rounded-xl border-2 border-slate-200 bg-white p-4 text-base font-bold text-slate-700 transition hover:border-emerald-400 has-[:checked]:border-emerald-500 has-[:checked]:bg-emerald-50 has-[:checked]:text-emerald-700">
                            <input type="radio" name="chains_status" className="hidden" checked={form.chains_status === "OK"} onChange={() => setForm({ ...form, chains_status: "OK", missingChains: 0 })} />
                            ✓ TUTTE PRESENTI E INTEGRE
                          </label>
                          <label className="flex w-full items-center justify-center gap-2 cursor-pointer rounded-xl border-2 border-slate-200 bg-white p-4 text-base font-bold text-slate-700 transition hover:border-rose-400 has-[:checked]:border-rose-500 has-[:checked]:bg-rose-50 has-[:checked]:text-rose-700">
                            <input type="radio" name="chains_status" className="hidden" checked={form.chains_status === "KO"} onChange={() => setForm({ ...form, chains_status: "KO", missingChains: form.missingChains || 1 })} />
                            ❌ MANCANTI / ROTTE
                          </label>
                        </div>
                        {form.chains_status === "KO" && (
                          <div className="mt-4 flex items-center justify-between bg-rose-50 p-4 rounded-xl border border-rose-200 animate-in fade-in slide-in-from-top-2">
                            <span className="font-semibold text-rose-800">Quante catenelle rotte?</span>
                            <div className="flex gap-2">
                              {[1, 2, 3].map(num => (
                                <button key={num} type="button" onClick={() => setForm({ ...form, missingChains: num })} className={`h-12 w-12 rounded-lg font-bold text-lg transition-colors ${form.missingChains === num ? 'bg-rose-600 text-white shadow-md' : 'bg-white text-rose-700 border border-rose-200 hover:bg-rose-100'}`}>{num}</button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="rounded-lg border-2 border-slate-200 bg-white p-4 space-y-4">
                      <span className="block text-lg font-black text-slate-800 flex items-center gap-2">
                        🧢 Cappello Colonna Idrante
                      </span>
                      
                      <div className="flex flex-col sm:flex-row items-center gap-3">
                        <label className="flex w-full items-center justify-center gap-2 cursor-pointer rounded-xl border-2 border-slate-200 bg-slate-50 p-3 text-sm font-bold text-slate-700 transition hover:border-blue-400 has-[:checked]:border-blue-600 has-[:checked]:bg-blue-50 has-[:checked]:text-blue-700">
                          <input
                            type="radio"
                            name="cappellotto_status"
                            checked={form.cappellotto_status === "integro"}
                            onChange={() => setForm({ ...form, cappellotto_status: "integro" })}
                            className="hidden"
                          />
                          Presente e integro
                        </label>
                        <label className="flex w-full items-center justify-center gap-2 cursor-pointer rounded-xl border-2 border-slate-200 bg-slate-50 p-3 text-sm font-bold text-slate-700 transition hover:border-red-400 has-[:checked]:border-red-600 has-[:checked]:bg-red-50 has-[:checked]:text-red-700">
                          <input
                            type="radio"
                            name="cappellotto_status"
                            checked={form.cappellotto_status === "mancante"}
                            onChange={() => setForm({ ...form, cappellotto_status: "mancante" })}
                            className="hidden"
                          />
                          Mancante
                        </label>
                        <label className="flex w-full items-center justify-center gap-2 cursor-pointer rounded-xl border-2 border-slate-200 bg-slate-50 p-3 text-sm font-bold text-slate-700 transition hover:border-amber-400 has-[:checked]:border-amber-600 has-[:checked]:bg-amber-50 has-[:checked]:text-amber-700">
                          <input
                            type="radio"
                            name="cappellotto_status"
                            checked={form.cappellotto_status === "danneggiato"}
                            onChange={() => setForm({ ...form, cappellotto_status: "danneggiato" })}
                            className="hidden"
                          />
                          Staccato / Danneggiato
                        </label>
                      </div>
                    </div>
                  </div>
                )}

                <div className="rounded-lg border-2 border-slate-200 bg-white p-4 space-y-4">
                  <span className="block text-lg font-black text-slate-800 flex items-center gap-2">
                    {isSottosuolo ? "🕳️ Chiusino Sottosuolo" : "🕳️ Pozzetto (A terra)"}
                  </span>
                  <div className="space-y-4">
                    <span className="block text-base font-semibold text-slate-700">{isSottosuolo ? "" : "Pozzetto presente?"}</span>
                    <div className="flex gap-4">
                      <label className="flex flex-1 items-center justify-center gap-2 cursor-pointer rounded-xl border-2 border-slate-200 bg-slate-50 p-3 text-lg font-bold text-slate-700 transition hover:border-blue-400 has-[:checked]:border-blue-600 has-[:checked]:bg-blue-100 has-[:checked]:text-blue-800">
                        <input
                          type="radio"
                          name="has_pit"
                          checked={form.has_pit === true}
                          onChange={() => setForm({ ...form, has_pit: true })}
                          className="hidden"
                        />
                        SÌ
                      </label>
                      <label className="flex flex-1 items-center justify-center gap-2 cursor-pointer rounded-xl border-2 border-slate-200 bg-slate-50 p-3 text-lg font-bold text-slate-700 transition hover:border-red-400 has-[:checked]:border-red-600 has-[:checked]:bg-red-100 has-[:checked]:text-red-800">
                        <input
                          type="radio"
                          name="has_pit"
                          checked={form.has_pit === false}
                          onChange={() => setForm({ ...form, has_pit: false, pit_status: null })}
                          className="hidden"
                        />
                        NO
                      </label>
                    </div>
                  </div>

                  {form.has_pit && (
                    <div className="pt-4 border-t border-slate-100 animate-in fade-in slide-in-from-top-2">
                      <span className="block text-base font-semibold text-slate-700 mb-3">Si apre?</span>
                      <div className="flex gap-4">
                        <label className="flex flex-1 items-center justify-center gap-2 cursor-pointer rounded-xl border-2 border-slate-200 bg-slate-50 p-3 text-lg font-bold text-slate-700 transition hover:border-blue-400 has-[:checked]:border-blue-600 has-[:checked]:bg-blue-50 has-[:checked]:text-blue-700">
                          <input
                            type="radio"
                            name="pit_status"
                            checked={form.pit_status === "apre_facilmente"}
                            onChange={() => setForm({ ...form, pit_status: "apre_facilmente" })}
                            className="hidden"
                          />
                          SÌ
                        </label>
                        <label className="flex flex-1 items-center justify-center gap-2 cursor-pointer rounded-xl border-2 border-slate-200 bg-slate-50 p-3 text-lg font-bold text-slate-700 transition hover:border-red-400 has-[:checked]:border-red-600 has-[:checked]:bg-red-50 has-[:checked]:text-red-700">
                          <input
                            type="radio"
                            name="pit_status"
                            checked={form.pit_status === "bloccato"}
                            onChange={() => setForm({ ...form, pit_status: "bloccato" })}
                            className="hidden"
                          />
                          NO
                        </label>
                      </div>
                    </div>
                  )}
                  
                  {form.has_pit && form.pit_status === "apre_facilmente" && (
                    <div className="pt-4 border-t border-slate-100 animate-in fade-in slide-in-from-top-2">
                      <span className="block text-base font-semibold text-slate-700 mb-2">📷 Foto interno pozzetto</span>
                      
                      <input
                        type="file"
                        accept="image/*"
                        capture="environment"
                        className="sr-only"
                        ref={inputPozzettoRef}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) {
                            setFilePozzetto(file);
                            setPreviewPozzetto(URL.createObjectURL(file));
                          }
                          setTimeout(() => { if (inputPozzettoRef.current) inputPozzettoRef.current.value = ''; }, 100);
                        }}
                      />
                      
                      {previewPozzetto ? (
                        <div className="space-y-2">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <button type="button" onClick={() => setZoomImage(previewPozzetto)} className="relative block w-full">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={previewPozzetto} alt="Preview Pozzetto" className="h-48 md:h-56 w-full object-contain rounded-lg border border-slate-200 bg-black" />
                            <span className="absolute bottom-2 right-2 rounded-lg bg-black/70 px-3 py-1.5 text-sm font-bold text-white">🔍 Tocca per ingrandire</span>
                          </button>
                          <div className="flex items-center gap-2">
                            <span className="flex-1 rounded-lg bg-emerald-500 py-2 text-center text-base font-black text-white shadow-sm">✓ FOTO OK</span>
                            <button
                              type="button"
                              onClick={() => inputPozzettoRef.current?.click()}
                              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 shadow-sm hover:bg-slate-100 transition"
                            >
                              CAMBIA FOTO
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => inputPozzettoRef.current?.click()}
                          className="flex w-full flex-col items-center justify-center gap-2 rounded-xl bg-blue-50 border-2 border-blue-200 py-6 text-blue-700 hover:bg-blue-100 transition active:scale-95"
                        >
                          <Camera size={28} aria-hidden="true" />
                          <span className="text-base font-black">OK - SCATTA FOTO</span>
                          <span className="text-sm font-semibold text-slate-600 px-3">Dopo lo scatto premi il segno ✓ per confermare</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {!isSottosuolo && (
            <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-500 border-b border-slate-100 pb-2">Stato & Conservazione</h3>
            
            <div className="space-y-6">
                <div>
                  <label className="mb-3 block text-base font-bold text-slate-800">Stato Funzionale</label>
                  <div className="grid grid-cols-1 gap-3">
                    {["Funzionante", "Non funzionante", "Da verificare"].map((statusOption) => (
                      <label key={statusOption} className="flex min-h-[56px] items-center gap-4 cursor-pointer rounded-xl border-2 border-slate-200 bg-white p-3 text-lg font-semibold text-slate-700 transition hover:border-blue-400 has-[:checked]:border-blue-600 has-[:checked]:bg-blue-50">
                        <input
                          type="radio"
                          name="status"
                          value={statusOption}
                          checked={form.status === statusOption}
                          onChange={() => setForm({ ...form, status: statusOption as HydrantStatus })}
                          className="h-6 w-6 shrink-0 text-blue-600 focus:ring-blue-500 border-slate-300"
                        />
                        {statusOption}
                      </label>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="mb-3 block text-base font-bold text-slate-800">Stato di Conservazione</label>
                  <div className="grid grid-cols-1 gap-3">
                    {["NUOVO", "DISCRETO", "SUFFICIENTE", "PESSIMO / DANNEGGIATO"].map((conditionOption) => (
                      <label key={conditionOption} className="flex min-h-[56px] items-center gap-4 cursor-pointer rounded-xl border-2 border-slate-200 bg-white p-3 text-lg font-semibold text-slate-700 transition hover:border-blue-400 has-[:checked]:border-blue-600 has-[:checked]:bg-blue-50">
                        <input
                          type="radio"
                          name="condition"
                          value={conditionOption}
                          checked={form.condition === conditionOption}
                          onChange={() => setForm({ ...form, condition: conditionOption as HydrantCondition })}
                          className="h-6 w-6 shrink-0 text-blue-600 focus:ring-blue-500 border-slate-300"
                        />
                        {conditionOption}
                      </label>
                    ))}
                  </div>
                </div>
                
                {!isSottosuolo && (
                  <div>
                    <label className="mb-3 block text-base font-bold text-slate-800">Da Verniciare?</label>
                    <div className="flex items-center gap-6">
                      <label className="flex flex-1 items-center justify-center gap-2 cursor-pointer rounded-xl border-2 border-slate-200 bg-white p-3 text-lg font-bold text-slate-700 transition hover:border-red-400 has-[:checked]:border-red-600 has-[:checked]:bg-red-50 has-[:checked]:text-red-700">
                        <input
                          type="radio"
                          name="needs_painting"
                          checked={form.needs_painting === true}
                          onChange={() => setForm({ ...form, needs_painting: true })}
                          className="hidden"
                        />
                        SI
                      </label>
                      <label className="flex flex-1 items-center justify-center gap-2 cursor-pointer rounded-xl border-2 border-slate-200 bg-white p-3 text-lg font-bold text-slate-700 transition hover:border-green-400 has-[:checked]:border-green-600 has-[:checked]:bg-green-50 has-[:checked]:text-green-700">
                        <input
                          type="radio"
                          name="needs_painting"
                          checked={form.needs_painting === false}
                          onChange={() => setForm({ ...form, needs_painting: false })}
                          className="hidden"
                        />
                        NO
                      </label>
                    </div>
                  </div>
                )}

                {/* Campo Perdita Acqua */}
                <div>
                  <label className="mb-3 flex items-center gap-2 text-base font-bold text-slate-800">
                    <Droplets size={18} className="text-blue-500" aria-hidden="true" />
                    Perdita d&apos;Acqua Visibile?
                  </label>
                  <div className="flex items-center gap-4">
                    <label className="flex flex-1 items-center justify-center gap-2 cursor-pointer rounded-xl border-2 border-slate-200 bg-white p-4 text-lg font-bold text-slate-700 transition hover:border-blue-400 has-[:checked]:border-blue-600 has-[:checked]:bg-blue-50 has-[:checked]:text-blue-800">
                      <input
                        type="radio"
                        name="water_leak"
                        checked={form.water_leak === true}
                        onChange={() => setForm({ ...form, water_leak: true })}
                        className="hidden"
                      />
                      💧 SÌ
                    </label>
                    <label className="flex flex-1 items-center justify-center gap-2 cursor-pointer rounded-xl border-2 border-slate-200 bg-white p-4 text-lg font-bold text-slate-700 transition hover:border-green-400 has-[:checked]:border-green-600 has-[:checked]:bg-green-50 has-[:checked]:text-green-800">
                      <input
                        type="radio"
                        name="water_leak"
                        checked={form.water_leak === false}
                        onChange={() => setForm({ ...form, water_leak: false })}
                        className="hidden"
                      />
                      ✅ NO
                    </label>
                  </div>
                </div>
            </div>
          </div>
          )}

          {!isSottosuolo && (
            <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-500 border-b border-slate-100 pb-2">Cartello di Segnalazione</h3>
            <div className="flex flex-col gap-2 sm:flex-row sm:gap-6">
              <label className="flex min-h-[44px] items-center gap-3 cursor-pointer rounded-lg px-2 py-2 text-base font-medium text-slate-700 active:bg-slate-100 transition-colors">
                <input
                  type="radio"
                  name="sign_present"
                  checked={form.sign_present === true}
                  onChange={() => setForm({ ...form, sign_present: true })}
                  className="h-6 w-6 shrink-0 text-blue-600 focus:ring-blue-500 border-slate-300"
                />
                Presente
              </label>
              <label className="flex min-h-[44px] items-center gap-3 cursor-pointer rounded-lg px-2 py-2 text-base font-medium text-slate-700 active:bg-slate-100 transition-colors">
                <input
                  type="radio"
                  name="sign_present"
                  checked={form.sign_present === false}
                  onChange={() => setForm({ ...form, sign_present: false })}
                  className="h-6 w-6 shrink-0 text-blue-600 focus:ring-blue-500 border-slate-300"
                />
                Assente
              </label>
            </div>
          </div>
          )}

          <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-500 border-b border-slate-100 pb-2">Accessibilità Mezzi</h3>
            <div className="flex flex-col gap-3">
              {[
                "A TUTTI I MEZZI / CAMION CISTERNA / STRADA PIÙ LARGA DI 3,5 METRI",
                "SOLO MEZZI LEGGERI",
              ].map((accessOption) => (
                <label key={accessOption} className="flex min-h-[56px] items-center gap-3 cursor-pointer rounded-xl border-2 border-slate-200 bg-white px-4 py-3 text-base font-bold text-slate-700 transition hover:border-blue-400 has-[:checked]:border-blue-600 has-[:checked]:bg-blue-50 has-[:checked]:text-blue-800">
                  <input
                    type="radio"
                    name="accessibility"
                    value={accessOption}
                    checked={form.accessibility === accessOption}
                    onChange={() => setForm({ ...form, accessibility: accessOption })}
                    className="h-6 w-6 shrink-0 text-blue-600 focus:ring-blue-500 border-slate-300"
                  />
                  {accessOption}
                </label>
              ))}
            </div>
          </div>

          <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-500 border-b border-slate-100 pb-2">
              Documentazione Fotografica <span className="text-xs text-slate-400 font-normal ml-1">(Opzionale)</span>
            </h3>
            <div className="grid grid-cols-1 gap-4">
              {/* FOTO 1 — Da vicino */}
              <input
                ref={inputRavvicinataRef}
                id="input-ravvicinata"
                type="file"
                accept="image/*"
                capture="environment"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    const objectUrl = URL.createObjectURL(file);
                    setFileRavvicinata(file);
                    setPreviewRavvicinata(objectUrl);
                  }
                  setTimeout(() => { if (inputRavvicinataRef.current) inputRavvicinataRef.current.value = ''; }, 100);
                }}
              />
              <div className="rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 p-4">
                <p className="text-base font-black text-slate-800 uppercase tracking-wide">📷 FOTO DA VICINO</p>
                <p className="text-lg font-black text-blue-700 mb-3">📏 A 1 METRO DALL&apos;IDRANTE</p>
                {previewRavvicinata ? (
                  <div className="space-y-2">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <button type="button" onClick={() => setZoomImage(previewRavvicinata)} className="relative block w-full">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={previewRavvicinata} alt="Ravvicinata" className="h-64 md:h-80 w-full object-contain rounded-lg border border-slate-200 bg-black" />
                      <span className="absolute bottom-2 right-2 rounded-lg bg-black/70 px-3 py-1.5 text-sm font-bold text-white">🔍 Tocca per ingrandire</span>
                    </button>
                    <div className="flex items-center gap-2 mt-3">
                      <span className="flex-1 rounded-xl bg-emerald-500 py-3 text-center text-base font-black text-white shadow-sm">✓ FOTO OK</span>
                      <button
                        type="button"
                        onClick={() => inputRavvicinataRef.current?.click()}
                        className="rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-bold text-slate-700 hover:bg-slate-100 transition shadow-sm"
                      >
                        Cambia foto
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => inputRavvicinataRef.current?.click()}
                    className="flex w-full flex-col items-center justify-center gap-2 rounded-xl bg-blue-50 border-2 border-blue-200 py-6 text-blue-700 hover:bg-blue-100 transition active:scale-95"
                  >
                    <Camera size={28} aria-hidden="true" />
                    <span className="text-base font-black">OK - SCATTA FOTO</span>
                    <span className="text-sm font-semibold text-slate-600 px-3">Dopo lo scatto premi il segno ✓ per confermare</span>
                  </button>
                )}
              </div>

              {/* FOTO 2 — Panoramica */}
              <input
                ref={inputPanoramicaRef}
                id="input-panoramica"
                type="file"
                accept="image/*"
                capture="environment"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    const objectUrl = URL.createObjectURL(file);
                    setFilePanoramica(file);
                    setPreviewPanoramica(objectUrl);
                    // Controllo orientamento: la panoramica deve essere orizzontale
                    const probe = new Image();
                    probe.onload = () => setPanoramicaVerticale(probe.naturalHeight > probe.naturalWidth);
                    probe.src = objectUrl;
                  }
                  setTimeout(() => { if (inputPanoramicaRef.current) inputPanoramicaRef.current.value = ''; }, 100);
                }}
              />
              <div className="rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 p-4">
                <p className="text-base font-black text-slate-800 uppercase tracking-wide">🌄 FOTO PANORAMICA ORIZZONTALE</p>
                <p className="text-lg font-black text-blue-700">📏 DA 4 A 6 METRI DI DISTANZA</p>
                <p className="text-base font-bold text-slate-700 mb-3">📱↔️ Tieni il telefono in ORIZZONTALE</p>
                {panoramicaVerticale && (
                  <p className="mb-3 rounded-lg border-2 border-amber-400 bg-amber-50 p-3 text-base font-bold text-amber-800">
                    ⚠️ La foto è verticale. Rifalla tenendo il telefono in orizzontale.
                  </p>
                )}
                {previewPanoramica ? (
                  <div className="space-y-2">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <button type="button" onClick={() => setZoomImage(previewPanoramica)} className="relative block w-full">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={previewPanoramica} alt="Panoramica" className="h-64 md:h-80 w-full object-contain rounded-lg border border-slate-200 bg-black" />
                      <span className="absolute bottom-2 right-2 rounded-lg bg-black/70 px-3 py-1.5 text-sm font-bold text-white">🔍 Tocca per ingrandire</span>
                    </button>
                    <div className="flex items-center gap-2 mt-3">
                      <span className="flex-1 rounded-xl bg-emerald-500 py-3 text-center text-base font-black text-white shadow-sm">✓ FOTO OK</span>
                      <button
                        type="button"
                        onClick={() => inputPanoramicaRef.current?.click()}
                        className="rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-bold text-slate-700 hover:bg-slate-100 transition shadow-sm"
                      >
                        Cambia foto
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => inputPanoramicaRef.current?.click()}
                    className="flex w-full flex-col items-center justify-center gap-2 rounded-xl bg-blue-50 border-2 border-blue-200 py-6 text-blue-700 hover:bg-blue-100 transition active:scale-95"
                  >
                    <Camera size={28} aria-hidden="true" />
                    <span className="text-base font-black">OK - SCATTA FOTO</span>
                    <span className="text-sm font-semibold text-slate-600 px-3">Dopo lo scatto premi il segno ✓ per confermare</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {!isSottosuolo && (
          <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-500 border-b border-slate-100 pb-2">Note Aggiuntive</h3>
            <Field label="Dettagli operativi">
              <textarea
                value={form.notes}
                onChange={(event) => setForm({ ...form, notes: event.target.value })}
                rows={4}
                placeholder="Accessibilita, pressione, manutenzioni, riferimenti..."
                className="w-full resize-none rounded-lg border border-slate-300 bg-slate-50 px-4 py-3 text-base outline-none transition focus:border-red-600 focus:ring-2 focus:ring-red-600/20"
              />
            </Field>
          </div>
          )}

          {/* Blocco Validazione */}
          {(() => {
            const hasPanoramica = filePanoramica !== null || !!editingHydrant?.photo_url;
            const isFormValid = isSottosuolo
              ? !!(form.street.trim() && form.accessibility !== "" && hasPanoramica)
              : !!(
                  form.street.trim() &&
                  form.status !== null &&
                  form.condition !== null &&
                  form.caps_status !== null &&
                  form.chains_status !== null &&
                  form.has_pit !== null &&
                  (form.has_pit === false || form.pit_status !== null) &&
                  form.cappellotto_status !== null &&
                  form.needs_painting !== null &&
                  form.sign_present !== null &&
                  form.accessibility !== "" &&
                  hasPanoramica
                );

            return (
              <div style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }} className="space-y-3">
                {!isFormValid && !isSaving && (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-700">
                    ⚠️ Compila tutti i campi obbligatori (incluse le scelte SÌ/NO e la foto panoramica) per sbloccare il salvataggio. Solo il "Civico" e le "Note" sono opzionali.
                  </div>
                )}
                <button
                  type="submit"
                  disabled={isSaving || !isFormValid}
                  className="flex h-14 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 px-4 text-base font-bold text-white shadow-lg shadow-teal-500/25 transition-all hover:scale-[1.02] hover:from-emerald-400 hover:to-teal-400 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50 disabled:grayscale"
                >
                  {isSaving ? (
                    <>
                      <Loader2 size={22} className="animate-spin" aria-hidden="true" />
                      {(message.includes("Caricamento") || message.includes("Salvataggio")) ? message : "Salvataggio in corso..."}
                    </>
                  ) : (
                    <>
                      <Save size={22} aria-hidden="true" />
                      {editingHydrant ? "✅ SALVA MODIFICHE" : "✅ CONFERMA INSERIMENTO"}
                    </>
                  )}
                </button>
              </div>
            );
          })()}
        </form>
        </div>
      </aside>
      )} {/* fine !isReadOnly */}

      {/* ── PULSANTE NUOVO IDRANTE — Grande e ben visibile (Editor) ── */}
      {canEdit && !isReadOnly && !draftPosition && (
        <div className="absolute inset-x-0 bottom-8 z-[500] flex justify-center px-4 pointer-events-none">
          <div className="relative pointer-events-auto">
            <span className="absolute inset-0 rounded-full animate-ping bg-blue-500/30" />
            <button
              type="button"
              onClick={handleNuovoIdrante}
              className="relative flex w-full min-w-[260px] max-w-xs items-center justify-center gap-3 rounded-full bg-gradient-to-r from-blue-600 to-indigo-700 py-5 px-8 text-xl font-black tracking-wide text-white shadow-[0_12px_50px_rgba(37,99,235,0.5)] transition-transform hover:scale-[1.03] hover:shadow-[0_16px_60px_rgba(37,99,235,0.6)] active:scale-95 border-[3px] border-white/30"
            >
              <MapPinPlus size={28} aria-hidden="true" />
              NUOVO IDRANTE
            </button>
          </div>
        </div>
      )}

      {/* Modal Idrante Più Vicino - Bottom Sheet / Drawer */}
      {isClosestListOpen && (
        <>
          {/* Nessun velo sulla mappa: gli idranti vicini restano visibili ed evidenziati */}
          <div className="absolute inset-x-0 bottom-0 z-[600] flex max-h-[40vh] md:max-h-[70vh] flex-col rounded-t-3xl border-t border-slate-200/80 bg-slate-50 shadow-[0_-12px_40px_rgb(0,0,0,0.15)] md:bottom-4 md:left-4 md:w-[400px] md:rounded-2xl md:border md:border-slate-200 md:shadow-2xl animate-in slide-in-from-bottom-full duration-300">
            <div className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-4 md:px-6 rounded-t-3xl md:rounded-t-2xl">
              <h2 className="text-lg font-black text-slate-900 flex items-center gap-2">
                <Siren className="text-blue-600" /> Idranti più vicini
              </h2>
              <button
                onClick={() => setIsClosestListOpen(false)}
                className="grid h-10 w-10 place-items-center rounded-full bg-slate-100 text-slate-600 transition-colors hover:bg-slate-200"
              >
                <X size={20} />
              </button>
            </div>

            {/* Solo idranti funzionanti, per tutti i ruoli: le altre viste stanno nel pannello di controllo */}
            <div className="flex items-center gap-2 border-b border-slate-200 bg-emerald-50 px-4 py-2.5 md:px-6">
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-black text-white">
                ✅ Solo idranti FUNZIONANTI
              </span>
            </div>

            <div className="flex-1 overflow-y-auto p-4 md:p-6 space-y-3">
              {closestHydrantsList.length === 0 ? (
                <div className="py-10 text-center bg-white rounded-2xl border-2 border-dashed border-slate-200 p-6">
                  <p className="text-slate-600 font-bold text-sm">
                    Nessun idrante funzionante trovato nelle vicinanze.
                  </p>
                </div>
              ) : (
                closestHydrantsList.map((h, i) => (
                  <div key={h.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-2xl border-2 border-slate-200 bg-white p-4 shadow-sm transition hover:border-blue-300">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-2xl font-black text-slate-900">{i + 1}.</span>
                        <span className="text-xl font-bold text-slate-500">ID {h.code}</span>
                        <span className={`inline-flex items-center px-2 py-0.5 rounded-md text-xs font-black ${
                          h.status === "Funzionante"
                            ? "bg-emerald-100 text-emerald-800"
                            : h.status === "Non funzionante"
                            ? "bg-rose-100 text-rose-800"
                            : "bg-amber-100 text-amber-800"
                        }`}>
                          {h.status === "Funzionante" ? "✅ Funzionante" : h.status === "Non funzionante" ? "❌ Non funzionante" : "⚠️ Da verificare"}
                        </span>
                      </div>
                      <p className="text-lg font-black text-slate-900 mt-1.5 leading-snug">
                        📍 {formatFullAddress(h)}
                      </p>

                      {/* Badge Accessibilità Mezzi Vigili del Fuoco */}
                      {(() => {
                        const access = checkVehicleAccessibility(h.accessibility);
                        return (
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <span className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-black tracking-wide border shadow-sm ${
                              access.isAccessible
                                ? "bg-emerald-100 text-emerald-900 border-emerald-300"
                                : "bg-rose-100 text-rose-900 border-rose-300"
                            }`}>
                              <span>{access.text}</span>
                            </span>
                            <span className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-black tracking-wide border shadow-sm bg-slate-100 text-slate-800 border-slate-300">
                              {String(h.type || "").trim().toLowerCase() === "sottosuolo" ? "⬇️ SOTTOSUOLO" : "⬆️ A COLONNA"}
                            </span>
                          </div>
                        );
                      })()}

                      <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg bg-blue-100 px-3 py-1 text-blue-800">
                        <LocateFixed size={18} />
                        <span className="text-2xl font-black">{Math.round(h.distance)}</span>
                        <span className="text-sm font-bold uppercase tracking-wider mt-1">metri</span>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-3">
                      <button
                        onClick={() => {
                          setIsClosestListOpen(false);
                          setFromClosestList(true);
                          setSelectedHydrant(h);
                        }}
                        className="flex-1 sm:flex-none flex items-center justify-center gap-2 rounded-xl bg-slate-800 px-5 py-3 text-base font-bold text-white transition hover:bg-slate-700 active:scale-95 min-h-[48px]"
                      >
                        Dettagli
                      </button>
                      <a
                        href={`https://www.google.com/maps/dir/?api=1&destination=${h.latitude},${h.longitude}&travelmode=driving`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex-1 sm:flex-none flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-3 text-base font-bold text-white transition hover:bg-indigo-700 active:scale-95 min-h-[48px]"
                        title="Naviga verso questo idrante"
                        aria-label="Naviga verso questo idrante"
                      >
                        <Navigation size={22} aria-hidden="true" />
                      </a>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </>
      )}

      {/* Scheda Dettaglio Idrante Full Screen */}
      {selectedHydrant && (
        <div className="absolute inset-0 z-[600] flex flex-col bg-slate-100 md:inset-y-4 md:inset-x-4 md:rounded-3xl md:shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-200">
          {/* Header */}
          <div className={`flex items-center justify-between px-4 py-5 md:px-6 ${
            selectedHydrant.status === "Non funzionante"
              ? "bg-rose-600"
              : selectedHydrant.status === "Funzionante"
              ? "bg-emerald-600"
              : "bg-amber-500"
          }`}>
            <div>
              <p className="text-xs font-bold uppercase tracking-widest text-white/70 mb-0.5">
                {selectedHydrant.type}
              </p>
              <h2 className="text-2xl font-black text-white leading-tight">
                {selectedHydrant.code ? `IDRANTE ${selectedHydrant.code}` : "IDRANTE"}
              </h2>
              <p className="text-xl font-black text-white mt-1">
                📍 {formatFullAddress(selectedHydrant)}
              </p>
            </div>
            <button
              onClick={() => {
                setSelectedHydrant(null);
                if (fromClosestList) {
                  setIsClosestListOpen(true);
                }
              }}
              className="flex items-center gap-2 shrink-0 rounded-full bg-white/20 px-4 py-2 text-white font-bold transition-colors hover:bg-white/30"
            >
              <ArrowLeft size={20} />
              <span className="hidden sm:inline">Indietro</span>
            </button>
          </div>

          {/* Foto Panoramica Fissa */}
          {selectedHydrant.photo_url && (
            <div className="shrink-0 relative h-48 md:h-64 w-full bg-slate-900">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={selectedHydrant.photo_url} alt="Vista Panoramica" onClick={() => setZoomImage(selectedHydrant.photo_url)} className="h-full w-full object-cover opacity-90 cursor-zoom-in" />
              <div className="absolute bottom-3 right-3 rounded-lg bg-black/60 px-3 py-1.5 text-xs font-bold text-white shadow-md backdrop-blur-md">
                📷 FOTO PANORAMICA
              </div>
            </div>
          )}

          {/* Content */}
          <div className="flex-1 overflow-y-auto p-4 md:p-5 space-y-4">

            {/* Stato + Naviga */}
            <div className="grid grid-cols-2 gap-3">
              <div className={`rounded-2xl p-4 flex flex-col gap-1 ${
                selectedHydrant.status === "Funzionante"
                  ? "bg-emerald-50 border-2 border-emerald-300"
                  : selectedHydrant.status === "Non funzionante"
                  ? "bg-rose-50 border-2 border-rose-300"
                  : "bg-amber-50 border-2 border-amber-300"
              }`}>
                <span className="text-xs font-bold uppercase tracking-wider text-slate-500">💧 Stato</span>
                <span className={`text-lg font-black leading-tight ${
                  selectedHydrant.status === "Funzionante" ? "text-emerald-700"
                  : selectedHydrant.status === "Non funzionante" ? "text-rose-700"
                  : "text-amber-700"
                }`}>
                  {STATUS_LABELS[selectedHydrant.status]}
                </span>
              </div>
              <a
                href={`https://www.google.com/maps/dir/?api=1&destination=${selectedHydrant.latitude},${selectedHydrant.longitude}&travelmode=driving`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex flex-col items-center justify-center gap-1 rounded-2xl bg-indigo-600 p-4 text-white transition hover:bg-indigo-700 active:scale-95"
                title="Naviga verso questo idrante"
                aria-label="Naviga verso questo idrante"
              >
                <Navigation size={36} aria-hidden="true" />
              </a>
            </div>

            {/* Dati tecnici */}
            <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
              <h3 className="text-sm font-bold uppercase tracking-wider text-slate-400">🔧 Dati Tecnici</h3>
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                  <span className="text-sm font-bold uppercase text-slate-400 block mb-1">Tipo</span>
                  <span className="text-xl font-black text-slate-800">{selectedHydrant.type}</span>
                </div>
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                  <span className="text-sm font-bold uppercase text-slate-400 block mb-1">Attacchi DN</span>
                  <span className="text-xl font-black text-slate-800">{selectedHydrant.dn || "—"}</span>
                </div>
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                  <span className="text-sm font-bold uppercase text-slate-400 block mb-1">Conservazione</span>
                  <span className="text-xl font-black text-slate-800">{selectedHydrant.condition || "—"}</span>
                </div>
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                  <span className="text-sm font-bold uppercase text-slate-400 block mb-1">Segnale</span>
                  <span className="text-xl font-black text-slate-800">{selectedHydrant.sign_present ? "✅ Sì" : "❌ No"}</span>
                </div>
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                  <span className="text-sm font-bold uppercase text-slate-400 block mb-2">🚗 Accessibilità</span>
                  {(() => {
                    const access = checkVehicleAccessibility(selectedHydrant.accessibility);
                    return (
                      <div className="flex flex-col gap-1.5">
                        <span className={`inline-flex self-start items-center gap-2 px-3 py-1.5 rounded-lg text-sm font-black tracking-wide border shadow-sm ${
                          access.isAccessible
                            ? "bg-emerald-100 text-emerald-900 border-emerald-300"
                            : "bg-rose-100 text-rose-900 border-rose-300"
                        }`}>
                          <span className="text-lg">{access.isAccessible ? "🚒" : "🚫"}</span>
                          <span>{access.text}</span>
                        </span>
                      </div>
                    );
                  })()}
                </div>
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                  <span className="text-xs font-bold uppercase text-slate-400 block mb-1">🎨 Da Verniciare</span>
                  <span className="text-lg font-black text-slate-800">{selectedHydrant.needs_painting === true ? "❌ Sì" : selectedHydrant.needs_painting === false ? "✅ No" : "—"}</span>
                </div>
              </div>
            </div>

            {/* Accessori */}
            <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">🕳️ Accessori & Pozzetto</h3>
              <div className="grid grid-cols-2 gap-3">
                <div className={`rounded-xl p-3 border-2 ${(selectedHydrant.caps_quantity ?? 0) > 0 ? "bg-rose-50 border-rose-300" : "bg-slate-50 border-slate-200"}`}>
                  <span className="text-xs font-bold uppercase text-slate-500 block mb-1">Tappi Mancanti</span>
                  <span className={`text-3xl font-black ${(selectedHydrant.caps_quantity ?? 0) > 0 ? "text-rose-600" : "text-slate-800"}`}>{selectedHydrant.caps_quantity ?? 0}</span>
                </div>
                <div className={`rounded-xl p-3 border-2 ${(selectedHydrant.chains_quantity ?? 0) > 0 ? "bg-rose-50 border-rose-300" : "bg-slate-50 border-slate-200"}`}>
                  <span className="text-xs font-bold uppercase text-slate-500 block mb-1">Catene Mancanti</span>
                  <span className={`text-3xl font-black ${(selectedHydrant.chains_quantity ?? 0) > 0 ? "text-rose-600" : "text-slate-800"}`}>{selectedHydrant.chains_quantity ?? 0}</span>
                </div>
                <div className="col-span-2 rounded-xl bg-slate-50 border-2 border-slate-200 p-3">
                  <span className="text-xs font-bold uppercase text-slate-500 block mb-1">🧢 Cappello Colonna</span>
                  <span className={`text-xl font-black ${
                    selectedHydrant.cappellotto_status === "mancante" || selectedHydrant.cappellotto_status === "danneggiato" 
                    ? "text-rose-600" : "text-slate-800"
                  }`}>
                    {selectedHydrant.cappellotto_status === "integro" ? "✅ Presente e integro" : 
                     selectedHydrant.cappellotto_status === "mancante" ? "❌ Mancante" : 
                     selectedHydrant.cappellotto_status === "danneggiato" ? "⚠️ Danneggiato" : "—"}
                  </span>
                </div>
                <div className="rounded-xl bg-slate-50 border-2 border-slate-200 p-3">
                  <span className="text-xs font-bold uppercase text-slate-500 block mb-1">🕳️ Pozzetto</span>
                  <span className="text-xl font-black text-slate-800">{selectedHydrant.has_pit ? "✅ Presente" : "❌ Assente"}</span>
                </div>
                {selectedHydrant.has_pit && (
                  <div className={`rounded-xl p-3 border-2 ${
                    selectedHydrant.pit_status === "bloccato" ? "bg-rose-50 border-rose-300" : "bg-slate-50 border-slate-200"
                  }`}>
                    <span className="text-xs font-bold uppercase text-slate-500 block mb-1">Stato Pozzetto</span>
                    <span className={`text-xl font-black ${
                      selectedHydrant.pit_status === "bloccato" ? "text-rose-600" : "text-slate-800"
                    }`}>
                      {selectedHydrant.pit_status === "apre_facilmente" ? "✅ Si apre" : 
                       selectedHydrant.pit_status === "bloccato" ? "❌ Bloccato" : 
                       selectedHydrant.pit_status === "non_ispezionabile" ? "⚠️ Non ispezionabile" : "—"}
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Azioni e registro manutenzione: solo nella mappa operativa */}
            {isOperativa && canEdit && (
              <MaintenanceSection
                hydrant={selectedHydrant}
                userName={currentUserName}
                isAdmin={isAdmin}
                onEdit={() => startEditHydrant(selectedHydrant)}
                onHydrantUpdated={(updated) => {
                  setHydrants((current) => current.map((h) => (h.id === updated.id ? updated : h)));
                  setSelectedHydrant(updated);
                }}
              />
            )}

            {/* Note */}
            <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">📝 Note</h3>
              <p className="text-base font-semibold text-slate-800 whitespace-pre-wrap leading-relaxed">
                {selectedHydrant.notes || "Nessuna nota presente."}
              </p>
            </div>

            {/* Foto Section */}
            {(selectedHydrant.photo_url || selectedHydrant.closeup_photo_url || selectedHydrant.pit_photo_url) && (
              <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">📷 Documentazione Fotografica</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {selectedHydrant.photo_url && (
                    <div className="space-y-1.5">
                      <span className="text-xs font-bold uppercase text-slate-500 block">Panoramica</span>
                      <a href={selectedHydrant.photo_url} onClick={(e) => { e.preventDefault(); setZoomImage(selectedHydrant.photo_url); }}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={selectedHydrant.photo_url} alt="Panoramica" className="w-full h-48 object-cover rounded-xl border border-slate-200 hover:opacity-90 transition" />
                      </a>
                    </div>
                  )}
                  {selectedHydrant.closeup_photo_url && (
                    <div className="space-y-1.5">
                      <span className="text-xs font-bold uppercase text-slate-500 block">Ravvicinata</span>
                      <a href={selectedHydrant.closeup_photo_url} onClick={(e) => { e.preventDefault(); setZoomImage(selectedHydrant.closeup_photo_url ?? null); }}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={selectedHydrant.closeup_photo_url} alt="Ravvicinata" className="w-full h-48 object-cover rounded-xl border border-slate-200 hover:opacity-90 transition" />
                      </a>
                    </div>
                  )}
                  {selectedHydrant.pit_photo_url && (
                    <div className="space-y-1.5">
                      <span className="text-xs font-bold uppercase text-slate-500 block">Interno Pozzetto</span>
                      <a href={selectedHydrant.pit_photo_url} onClick={(e) => { e.preventDefault(); setZoomImage(selectedHydrant.pit_photo_url ?? null); }}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={selectedHydrant.pit_photo_url} alt="Pozzetto" className="w-full h-48 object-cover rounded-xl border border-slate-200 hover:opacity-90 transition" />
                      </a>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

        </div>
      )}
      {zoomImage && <ImageLightbox src={zoomImage} onClose={() => setZoomImage(null)} />}
    </main>
  );
}

/** Drawer handle with touch drag support for mobile bottom sheet */
function DrawerHandle({
  isOpen,
  onToggle,
  children,
}: {
  isOpen: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  const startY = useRef<number | null>(null);
  const currentY = useRef<number | null>(null);

  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    startY.current = e.touches[0].clientY;
    currentY.current = e.touches[0].clientY;
  }, []);

  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    currentY.current = e.touches[0].clientY;
  }, []);

  const handleTouchEnd = useCallback(() => {
    if (startY.current === null || currentY.current === null) return;
    const delta = currentY.current - startY.current;
    const THRESHOLD = 50;

    if (isOpen && delta > THRESHOLD) {
      // Swipe down → close
      onToggle();
    } else if (!isOpen && delta < -THRESHOLD) {
      // Swipe up → open
      onToggle();
    }

    startY.current = null;
    currentY.current = null;
  }, [isOpen, onToggle]);

  return (
    <div
      className="sticky top-0 z-10 border-b border-slate-100 bg-white/95 px-5 pt-5 pb-4 backdrop-blur-md md:pt-4 md:cursor-auto cursor-pointer select-none touch-pan-y"
      onClick={onToggle}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      {/* Drag handle pill for mobile */}
      <div className="md:hidden absolute top-2 left-1/2 -translate-x-1/2 w-10 h-1 bg-slate-300 rounded-full" />
      {children}
    </div>
  );
}

function Field({ label, required, children }: { label: string; required?: boolean; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-2 block text-sm font-semibold text-slate-800">
        {label}
        {required && <span className="ml-1 text-red-500" aria-hidden="true">*</span>}
      </span>
      {children}
    </label>
  );
}

function Stat({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
}) {
  return (
    <div className="rounded-md border border-slate-200 bg-slate-50 px-2 py-2">
      <div className="flex items-center gap-1.5 text-xs text-slate-600">
        {icon}
        <span className="truncate">{label}</span>
      </div>
      <p className="mt-1 text-xl font-semibold text-slate-950">{value}</p>
    </div>
  );
}

/** Searchable Street Combobox / Autocomplete */
function StreetCombobox({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const filteredStreets = useMemo(() => {
    if (!value.trim()) return SAMPLE_STREETS;
    return SAMPLE_STREETS.filter((s) =>
      s.toLowerCase().includes(value.toLowerCase())
    );
  }, [value]);

  return (
    <div className="relative">
      <div className="relative flex items-center">
        <input
          type="text"
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            setIsOpen(true);
          }}
          onFocus={() => setIsOpen(true)}
          onBlur={() => setTimeout(() => setIsOpen(false), 200)}
          placeholder={placeholder || "Cerca o inserisci via..."}
          className="h-12 w-full rounded-lg border border-slate-300 bg-slate-50 px-4 pr-10 text-base outline-none transition focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
        />
        <ChevronDown
          size={18}
          className="pointer-events-none absolute right-3 text-slate-400"
        />
      </div>

      {isOpen && filteredStreets.length > 0 && (
        <ul className="absolute z-[600] mt-1 max-h-48 w-full overflow-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg backdrop-blur-md">
          {filteredStreets.map((street) => (
            <li
              key={street}
              onMouseDown={() => {
                onChange(street);
                setIsOpen(false);
              }}
              className="cursor-pointer px-4 py-2 text-sm text-slate-800 hover:bg-blue-50 hover:text-blue-700 active:bg-blue-100"
            >
              {street}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Foto a schermo intero: tocca per ingrandire/ridurre, trascina per spostarti. */
function ImageLightbox({ src, onClose }: { src: string; onClose: () => void }) {
  const [zoomed, setZoomed] = useState(false);
  return (
    <div className="fixed inset-0 z-[10000] flex flex-col bg-black">
      <div className="flex items-center justify-between p-3 text-white">
        <span className="text-sm font-bold">{zoomed ? "Tocca per ridurre" : "Tocca la foto per ingrandire"}</span>
        <button
          type="button"
          onClick={onClose}
          className="flex items-center gap-2 rounded-xl bg-white/15 px-4 py-2 text-base font-bold hover:bg-white/25"
        >
          <X size={20} /> CHIUDI
        </button>
      </div>
      <div className={`flex-1 ${zoomed ? "overflow-auto" : "overflow-hidden flex items-center justify-center"}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={src}
          alt="Foto ingrandita"
          onClick={() => setZoomed((z) => !z)}
          className={zoomed ? "max-w-none w-[250%] cursor-zoom-out" : "max-h-full max-w-full object-contain cursor-zoom-in"}
        />
      </div>
    </div>
  );
}
