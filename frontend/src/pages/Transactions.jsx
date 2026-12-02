import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import api, { CURRENCIES, fmtMoney, fmtDate, formatApiError, postCreate } from "@/lib/api";
import { useAuth } from "@/context/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import AmountInput from "@/components/AmountInput";
import ReceiptScanner from "@/components/ReceiptScanner";
import AIEntry from "@/components/AIEntry";
import { takeSharedReceipt } from "@/lib/sharedReceipt";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import ConfirmDialog from "@/components/ConfirmDialog";
import { Plus, Trash2, Pencil, FileDown, FileUp, X, Repeat, CreditCard, Check, SlidersHorizontal, ChevronDown, ArrowUp, ArrowDown, ArrowUpDown } from "lucide-react";
import { toast } from "sonner";
import { exportCSV } from "@/lib/exporters";
import { useIsDesktop } from "@/hooks/useMediaQuery";
import { defaultAccountFor } from "@/lib/accounts";

import { getMonthNames, translate as tr } from "@/i18n";
import { useThemedColor } from "@/lib/colors";
const STATUS_LABEL = { paid: tr("Pago"), pending: tr("Pendente"), cancelled: tr("Cancelado") };
const TYPE_LABEL = { income: tr("Receita"), expense: tr("Despesa"), transfer: tr("Transferência") };
const MONTHS = getMonthNames("short");
const PERIOD_KEY = "aura_period";
const SORT_FIELDS = ["date", "description", "category", "person", "type", "status", "amount"];
const SORT_LABELS = {
  date: "Data", description: "Descrição", category: "Categoria", person: "Pessoa",
  type: "Tipo", status: "Status", amount: "Valor",
};

export function sortTransactions(items, sort, categories = []) {
  if (!sort?.field || !sort?.direction) return items;
  const categoryNames = new Map(categories.map(category => [category.id, tr(category.name)]));
  const getValue = (item) => {
    switch (sort.field) {
      case "date": return item.date || "";
      case "description": return item.description || "";
      case "category": return categoryNames.get(item.category_id) || "";
      case "person": return item.person?.name || "";
      case "type": return TYPE_LABEL[item.type] || item.type || "";
      case "status": return STATUS_LABEL[item.status] || item.status || "";
      case "amount": return Number(item.amount) || 0;
      default: return "";
    }
  };
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const sign = sort.direction === "asc" ? 1 : -1;
  return items.map((item, index) => ({ item, index })).sort((a, b) => {
    const first = getValue(a.item);
    const second = getValue(b.item);
    const comparison = sort.field === "amount"
      ? first - second
      : collator.compare(String(first), String(second));
    return sign * comparison || a.index - b.index;
  }).map(({ item }) => item);
}

function readSavedPeriod() {
  try { return JSON.parse(localStorage.getItem(PERIOD_KEY)) || null; } catch { return null; }
}

export function transactionFiltersFromSearchParams(searchParams, savedPeriod = null, date = new Date()) {
  const params = typeof searchParams === "string" ? new URLSearchParams(searchParams) : searchParams;
  return {
    status: params.get("status") || "",
    type: params.get("type") || "",
    category_id: params.get("category_id") || "",
    year: params.get("year") || savedPeriod?.year || String(date.getFullYear()),
    month: params.get("month") || savedPeriod?.month || String(date.getMonth() + 1),
    account_id: params.get("account_id") || "",
    currency: params.get("currency") || "",
  };
}

export function transactionQueryParams(filters) {
  return Object.fromEntries(Object.entries(filters).filter(([, value]) => value));
}

import { transactionPayloadFromForm, applyAIDraftToForm } from "@/lib/transactionForm";
export { transactionPayloadFromForm, applyAIDraftToForm } from "@/lib/transactionForm";
export { defaultAccountFor };

export default function Transactions() {
  const { user } = useAuth();
  const curr = user?.currency || "EUR";
  const [items, setItems] = useState([]);
  const [cats, setCats] = useState([]);
  const [accs, setAccs] = useState([]);
  const [accsLoaded, setAccsLoaded] = useState(false);
  const [transactionViewport, setTransactionViewport] = useState({
    top: 0,
    height: typeof window !== "undefined"
      ? (window.visualViewport?.height || window.innerHeight)
      : 700,
  });
  const [people, setPeople] = useState([]);
  const now = new Date();
  const [searchParams, setSearchParams] = useSearchParams();
  const [filter, setFilter] = useState(() => (
    transactionFiltersFromSearchParams(searchParams, readSavedPeriod())
  ));
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(defaultForm());
  const [sharedReceipt, setSharedReceipt] = useState(null);
  const [entryMode, setEntryMode] = useState(null); // "escanear" | "falar" from the quick-add menu
  const [rateLoading, setRateLoading] = useState(false);
  const [rateError, setRateError] = useState("");
  const [confirmDel, setConfirmDel] = useState(null);
  const [selected, setSelected] = useState([]);
  const [bulkConfirm, setBulkConfirm] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sort, setSort] = useState({ field: null, direction: null });
  const sortedItems = useMemo(() => sortTransactions(items, sort, cats), [items, sort, cats]);
  const cycleSort = (field) => setSort(current => {
    if (current.field !== field) return { field, direction: "asc" };
    if (current.direction === "asc") return { field, direction: "desc" };
    return { field: null, direction: null };
  });
  const sortHeader = (field) => {
    const active = sort.field === field;
    const Icon = !active ? ArrowUpDown : sort.direction === "asc" ? ArrowUp : ArrowDown;
    const label = tr(SORT_LABELS[field]);
    const next = !active ? tr("crescente") : sort.direction === "asc" ? tr("decrescente") : tr("original");
    return (
      <button type="button" onClick={() => cycleSort(field)}
        className="inline-flex items-center gap-1.5 rounded px-1 py-1 hover:bg-[#E5E4E0] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#061B4A]"
        title={`${label}: ${next}`} aria-label={`${label}: ${next}`}
        data-testid={`sort-${field}`}>
        <span>{label}</span>
        <Icon size={14} aria-hidden="true" className={active ? "text-[#061B4A]" : "opacity-50"} />
      </button>
    );
  };
  const isDesktop = useIsDesktop();
  const themed = useThemedColor();
  const loadRequestRef = useRef(0);
  const {
    status: filterStatus,
    type: filterType,
    category_id: filterCategoryId,
    year: filterYear,
    month: filterMonth,
    account_id: filterAccountId,
    currency: filterCurrency,
  } = filter;

  function defaultForm() {
    const account = defaultAccountFor(accs, curr);
    return {
      type: "expense",
      date: new Date().toISOString().slice(0, 10),
      amount: "",
      category_id: "",
      person_id: "",
      account_id: account?.id || "",
      from_account_id: "",
      to_account_id: "",
      payment_method: "",
      description: "",
      notes: "",
      status: "paid",
      repeat: "none",
      currency: account?.currency || curr,
      exchange_rate: "",
      target_amount: "",
      rate_source: "automatic",
      rate_date: "",
      rate_estimated: false,
    };
  }

  const load = useCallback(() => {
    const requestId = ++loadRequestRef.current;
    const params = transactionQueryParams({
      status: filterStatus,
      type: filterType,
      category_id: filterCategoryId,
      year: filterYear,
      month: filterMonth,
      account_id: filterAccountId,
      currency: filterCurrency,
    });
    return api.get("/transactions", { params }).then(r => {
      if (requestId !== loadRequestRef.current) return;
      setItems(r.data);
      setSelected([]);
    });
  }, [filterStatus, filterType, filterCategoryId, filterYear, filterMonth, filterAccountId, filterCurrency]);

  useEffect(() => {
    let active = true;
    // Categories are loaded first because a fully empty legacy reset is
    // automatically repaired by this endpoint before accounts are fetched.
    const loadInitialData = async () => {
      try {
        const { data } = await api.get("/categories");
        if (active) setCats(data);
      } catch (err) {
        if (active) toast.error(formatApiError(err));
      }
      try {
        const { data } = await api.get("/accounts");
        if (active) setAccs(data);
      } catch (err) {
        if (active) toast.error(formatApiError(err));
      } finally {
        if (active) setAccsLoaded(true);
      }
    };
    loadInitialData();
    api.get("/reports/filter-options").then(r => {
      if (active) setPeople((r.data?.participants || []).filter(person => !person.self));
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const viewport = window.visualViewport;
    const updateViewport = () => setTransactionViewport({
      top: viewport?.offsetTop ?? 0,
      height: viewport?.height ?? window.innerHeight,
    });
    updateViewport();
    viewport?.addEventListener("resize", updateViewport);
    viewport?.addEventListener("scroll", updateViewport);
    window.addEventListener("resize", updateViewport);
    return () => {
      viewport?.removeEventListener("resize", updateViewport);
      viewport?.removeEventListener("scroll", updateViewport);
      window.removeEventListener("resize", updateViewport);
    };
  }, [open]);

  const sourceAccount = form.type === "transfer"
    ? accs.find(a => a.id === form.from_account_id)
    : accs.find(a => a.id === form.account_id);
  const targetAccount = form.type === "transfer"
    ? accs.find(a => a.id === form.to_account_id)
    : null;
  const sourceCurrency = sourceAccount?.currency || form.currency || curr;
  const targetCurrency = targetAccount?.currency || curr;
  const needsExchangeRate = sourceCurrency !== targetCurrency;
  const numericRate = Number(form.exchange_rate);
  const numericAmount = Number(form.amount);
  const convertedAmount = numericAmount > 0 && numericRate > 0
    ? numericAmount * numericRate
    : null;
  const rateContext = `${form.type}|${form.currency}|${form.account_id}|${form.from_account_id}|${form.to_account_id}|${form.date}`;
  const editingRateContext = editing
    ? `${editing.type}|${editing.currency || curr}|${editing.account_id || ""}|${editing.from_account_id || ""}|${editing.to_account_id || ""}|${editing.date}`
    : "";

  useEffect(() => {
    if (!open || (form.type === "transfer" && (!sourceAccount || !targetAccount))) return;
    if (editing && rateContext === editingRateContext) return;
    if (sourceCurrency === targetCurrency) {
      setRateLoading(false);
      setRateError("");
      setForm(previous => ({
        ...previous,
        exchange_rate: "1",
        target_amount: previous.type === "transfer" ? previous.amount : previous.target_amount,
        rate_source: "automatic",
        rate_date: previous.date,
        rate_estimated: false,
      }));
      return;
    }
    let active = true;
    setRateLoading(true);
    setRateError("");
    if (sourceCurrency !== targetCurrency) {
      setForm(previous => ({
        ...previous,
        exchange_rate: "",
        rate_date: "",
        rate_estimated: false,
      }));
    }
    api.get("/exchange-rates/quote", { params: {
      from_currency: sourceCurrency,
      to_currency: targetCurrency,
      date: form.date,
    }}).then(response => {
      if (!active) return;
      const rate = Number(response.data.rate);
      if (!Number.isFinite(rate) || rate <= 0) {
        throw new Error(tr("A API não retornou uma cotação válida"));
      }
      setForm(previous => ({
        ...previous,
        exchange_rate: String(rate),
        target_amount: previous.type === "transfer" && previous.amount
          ? String((Number(previous.amount) * rate).toFixed(2))
          : previous.target_amount,
        rate_source: "automatic",
        rate_date: response.data.date || "",
        rate_estimated: Boolean(response.data.estimated),
      }));
    }).catch(err => {
      if (!active) return;
      const message = formatApiError(err);
      setRateError(message);
      toast.error(message);
    }).finally(() => {
      if (active) setRateLoading(false);
    });
    return () => { active = false; };
  }, [open, editing, form.type, form.account_id, form.from_account_id, form.to_account_id, form.date, sourceCurrency, targetCurrency, sourceAccount, targetAccount, rateContext, editingRateContext]);
  useEffect(() => {
    load();
    return () => { loadRequestRef.current += 1; };
  }, [load]);

  // React to URL changes (when user navigates from another page like Dashboard)
  const sp = searchParams.toString();
  useEffect(() => {
    setFilter(transactionFiltersFromSearchParams(sp, readSavedPeriod()));
  }, [sp]);

  // Persist last month/year selection so it is kept across navigation
  useEffect(() => {
    if (filter.year && filter.month) {
      try { localStorage.setItem(PERIOD_KEY, JSON.stringify({ year: filter.year, month: filter.month })); } catch (_) {}
    }
  }, [filter.year, filter.month]);

  const clearFilters = () => {
    setFilter({ status: "", type: "", category_id: "", year: "", month: "", account_id: "", currency: "" });
    setSearchParams({}, { replace: true });
  };
  const hasActiveFilters = Object.values(filter).some(Boolean);

  const openEdit = (t) => {
    setEditing(t);
    setForm({
      type: t.type, date: t.date, amount: String(t.amount),
      category_id: t.category_id || "", person_id: t.person_id || "",
      account_id: t.account_id || "",
      from_account_id: t.from_account_id || "", to_account_id: t.to_account_id || "",
      payment_method: t.payment_method || "", description: t.description || "",
      notes: t.notes || "", status: t.status,
      currency: t.currency || curr,
      exchange_rate: String(t.type === "transfer" ? (t.transfer_exchange_rate || 1) : (t.exchange_rate_to_base || 1)),
      target_amount: String(t.target_amount ?? t.amount),
      rate_source: t.rate_source === "manual" ? "manual" : "automatic",
      rate_date: t.rate_date || "",
      rate_estimated: false,
    });
    setOpen(true);
  };

  const openNew = (mode = null) => {
    setEntryMode(mode);
    setSharedReceipt(null);
    setEditing(null);
    setRateError("");
    setRateLoading(false);
    setForm(defaultForm());
    setOpen(true);
  };

  // Quick add from the mobile bottom bar ("+"): /lancamentos?novo=1 opens the
  // form once wallets are known, so the default wallet can be preselected.
  const quickAdd = accsLoaded && searchParams.get("novo") === "1";
  useEffect(() => {
    if (!quickAdd) return;
    const next = new URLSearchParams(searchParams);
    next.delete("novo");
    const mode = next.get("modo");
    next.delete("modo");
    setSearchParams(next, { replace: true });
    openNew(mode === "escanear" || mode === "falar" ? mode : null);
  }, [quickAdd]); // eslint-disable-line react-hooks/exhaustive-deps

  // A receipt photo shared from another app (Android share sheet) arrives via
  // the service worker as /lancamentos?recibo=compartilhado.
  const sharedArrival = accsLoaded && searchParams.get("recibo") === "compartilhado";
  useEffect(() => {
    if (!sharedArrival) return;
    const next = new URLSearchParams(searchParams);
    next.delete("recibo");
    setSearchParams(next, { replace: true });
    takeSharedReceipt().then((file) => {
      openNew();
      if (file) setSharedReceipt(file);
      else toast.error(tr("O arquivo compartilhado não chegou. Tente de novo pelo botão Ler recibo."));
    });
  }, [sharedArrival]); // eslint-disable-line react-hooks/exhaustive-deps

  const applyReceipt = ({ total, date, merchant, category_id }) => {
    setForm((current) => ({
      ...current,
      type: current.type === "transfer" ? "expense" : current.type,
      amount: total ? total.toFixed(2) : current.amount,
      date: date || current.date,
      description: merchant || current.description,
      category_id: category_id || current.category_id,
    }));
  };

  const applyVoice = ({ amount, type, description }) => {
    setForm((current) => ({
      ...current,
      type,
      amount: amount ? amount.toFixed(2) : current.amount,
      description: description || current.description,
    }));
  };

  const applyAI = (draft) => {
    setForm(current => applyAIDraftToForm(current, draft, curr));
  };

  const submit = async (e) => {
    e.preventDefault();
    const amount = Number(form.amount);
    const exchangeRate = needsExchangeRate ? Number(form.exchange_rate) : 1;
    if (!Number.isFinite(amount) || amount <= 0) {
      toast.error(tr("Informe um valor maior que zero"));
      return;
    }
    if (rateLoading) {
      toast.error(tr("Aguarde a cotação automática"));
      return;
    }
    if (needsExchangeRate && (!Number.isFinite(exchangeRate) || exchangeRate <= 0)) {
      toast.error(tr("Informe uma cotação válida antes de salvar"));
      return;
    }
    try {
      // Recurring payment created straight from Lançamentos
      if (!editing && form.repeat && form.repeat !== "none" && form.type !== "transfer") {
        await postCreate("/recurrences", {
          type: form.type,
          amount: parseFloat(form.amount) || 0,
          category_id: form.category_id || null,
          person_id: form.person_id || null,
          account_id: form.account_id || null,
          payment_method: form.payment_method || null,
          description: form.description,
          currency: sourceCurrency,
          exchange_rate: exchangeRate,
          rate_source: form.rate_source,
          frequency: form.repeat,
          next_run: form.date,
          active: true,
        });
        toast.success(tr("Pagamento recorrente criado"));
        setOpen(false); setEditing(null); setForm(defaultForm()); load();
        return;
      }
      const body = transactionPayloadFromForm(form, { sourceCurrency, exchangeRate });
      if (editing) {
        await api.put(`/transactions/${editing.id}`, body);
        toast.success(tr("Lançamento atualizado"));
      } else {
        await postCreate("/transactions", body);
        toast.success(tr("Lançamento criado"));
      }
      setOpen(false); setEditing(null); setForm(defaultForm()); load();
    } catch (err) { toast.error(formatApiError(err)); }
  };

  const remove = async () => {
    if (!confirmDel) return;
    await api.delete(`/transactions/${confirmDel.id}`);
    setConfirmDel(null);
    toast.success(tr("Lançamento excluído"));
    load();
  };

  const selectableIds = () => items.filter(t => t.editable !== false).map(t => t.id);
  const allSelected = selected.length > 0 && selected.length === selectableIds().length;
  const toggleSelect = (id) => setSelected(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  const toggleSelectAll = () => setSelected(allSelected ? [] : selectableIds());
  const bulkDelete = async () => {
    try {
      const r = await api.post("/transactions/bulk-delete", { ids: selected });
      toast.success(tr("{count} lançamento(s) excluído(s)", { count: r.data?.deleted ?? selected.length }));
    } catch (err) { toast.error(formatApiError(err)); }
    setBulkConfirm(false);
    load();
  };

  const activeFilterCount = ["type", "status", "category_id", "account_id", "currency"]
    .filter(key => filter[key]).length;

  const amountClass = (t) => (
    t.type === "income" ? "text-emerald-600" : t.type === "expense" ? "text-rose-600" : "text-[#1A1C1A]"
  );

  const amountSign = (t) => {
    if (t.source === "settlement") {
      return ["out", "credit_reversal"].includes(t.settlement_direction) ? "-" : "+";
    }
    if (t.type === "expense") return "-";
    if (t.type === "income") return "+";
    return "";
  };

  const renderBadges = (t) => (
    <>
      {(t.recurrence_id || t.notes === "(recorrente)") && (
        <span data-testid={`tx-recurrent-badge-${t.id}`}
          className="inline-flex items-center gap-1 text-[10px] font-medium text-[#061B4A] bg-[#E7FAF5] rounded-full px-2 py-0.5">
          <Repeat size={10} /> {tr("Recorrente")}
        </span>
      )}
      {t.source === "installment" && (
        <span data-testid={`tx-installment-badge-${t.id}`}
          className="inline-flex items-center gap-1 text-[10px] font-medium text-[#8A5A00] bg-orange-50 rounded-full px-2 py-0.5">
          <CreditCard size={10} /> {tr("Parcela")}
        </span>
      )}
      {t.source === "receivable" && (
        <span data-testid={`tx-receivable-badge-${t.id}`}
          className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-700 bg-emerald-50 rounded-full px-2 py-0.5">
          {tr("A receber")}
        </span>
      )}
      {t.source === "shared_expense" && (
        <span data-testid={`tx-shared-badge-${t.id}`}
          className="inline-flex items-center gap-1 text-[10px] font-medium text-[#0D5DD7] bg-[#EEF4FF] rounded-full px-2 py-0.5">
          {tr("Compartilhada")}
        </span>
      )}
      {t.source === "settlement" && (
        <span data-testid={`tx-settlement-badge-${t.id}`}
          className="inline-flex items-center gap-1 text-[10px] font-medium text-violet-700 bg-violet-50 rounded-full px-2 py-0.5">
          {tr("Acerto")}
        </span>
      )}
      {t.overdue && (
        <span data-testid={`tx-overdue-badge-${t.id}`}
          className="inline-flex items-center gap-1 text-[10px] font-medium text-[#D9453B] bg-red-50 rounded-full px-2 py-0.5">
          {tr("Atrasada")}
        </span>
      )}
    </>
  );

  const renderAmount = (t) => (
    <>
      <div>{amountSign(t)}{fmtMoney(t.amount, t.currency || curr)}</div>
      {t.type === "transfer" && t.target_currency && t.source !== "settlement" && (
        <div className="text-xs text-[#6B7068]">→ {fmtMoney(t.target_amount ?? t.amount, t.target_currency)}</div>
      )}
      {t.type !== "transfer" && (t.currency || curr) !== curr && (
        <div className="text-xs text-[#6B7068]">≈ {fmtMoney(t.base_amount || 0, curr)}</div>
      )}
    </>
  );

  // p-2.5 on phones gives a ~40px touch target; desktop keeps the compact row.
  const actionButton = "p-2.5 md:p-1 rounded-lg";

  const renderActions = (t) => {
    if (t.editable === false) {
      if (t.source === "installment") {
        return (
          <button onClick={() => payInstallment(t)} data-testid={`tx-installment-pay-${t.id}`}
            className={`${actionButton} ${t.status === "paid" ? "text-emerald-600" : "text-[#6B7068] hover:text-emerald-600"}`}
            title={t.status === "paid" ? "Marcar como pendente" : "Confirmar pagamento"}
            aria-label={t.status === "paid" ? "Marcar como pendente" : "Confirmar pagamento"}>
            <Check size={16} />
          </button>
        );
      }
      if (t.source === "receivable") {
        return (
          <button onClick={() => receiveReceivable(t)} data-testid={`tx-receivable-receive-${t.id}`}
            className={`${actionButton} text-[#6B7068] hover:text-emerald-600`}
            title="Confirmar recebimento" aria-label="Confirmar recebimento">
            <Check size={16} />
          </button>
        );
      }
      return (
        <span
          className="text-xs text-[#6B7068] italic pr-1"
          title={t.source === "shared_expense"
            ? tr("Edite em Despesas Compartilhadas")
            : tr("Lançamento vinculado")}
        >
          {tr("Vinculado")}
        </span>
      );
    }
    return (
      <>
        {t.status !== "cancelled" && (
          <button
            onClick={() => payTransaction(t)}
            data-testid={`tx-pay-${t.id}`}
            className={`${actionButton} ${
              t.status === "paid"
                ? "text-emerald-600 hover:bg-emerald-50"
                : t.overdue
                  ? "text-rose-600 hover:bg-rose-50 animate-pulse"
                  : "text-[#6B7068] hover:text-emerald-600 hover:bg-emerald-50"
            }`}
            title={t.status === "paid" ? "Marcar como pendente" : "Confirmar pagamento"}
            aria-label={t.status === "paid" ? "Marcar como pendente" : "Confirmar pagamento"}
          >
            <Check size={16} />
          </button>
        )}
        <button onClick={() => openEdit(t)} className={`${actionButton} text-[#6B7068] hover:text-[#061B4A]`}
          data-testid={`tx-edit-${t.id}`} title={tr("Editar")} aria-label={tr("Editar")}>
          <Pencil size={16} />
        </button>
        <button onClick={() => setConfirmDel(t)} className={`${actionButton} text-[#6B7068] hover:text-[#D9453B]`}
          data-testid={`tx-delete-${t.id}`} title={tr("Excluir")} aria-label={tr("Excluir")}>
          <Trash2 size={16} />
        </button>
      </>
    );
  };

  const payInstallment = async (t) => {
    await api.post(`/installments/${t.id}/pay`);
    toast.success(t.status === "paid" ? "Parcela reaberta" : "Parcela paga");
    load();
  };

  const receiveReceivable = async (t) => {
    try {
      await api.post(`/receivables/${t.id}/receive`, { received: true });
      toast.success("Recebimento confirmado");
      load();
    } catch (err) { toast.error(formatApiError(err)); }
  };

  const payTransaction = async (t) => {
    try {
      const r = await api.post(`/transactions/${t.id}/pay`);
      const ns = r.data?.status;
      toast.success(ns === "paid" ? tr("Pagamento confirmado") : tr("Lançamento marcado como pendente"));
      load();
    } catch (err) { toast.error(formatApiError(err)); }
  };

  const handleCSV = () => {
    if (items.length === 0) { toast.error(tr("Nada para exportar")); return; }
    exportCSV(
      `lancamentos_${new Date().toISOString().slice(0, 10)}.csv`,
      [tr("Data"), tr("Descrição"), tr("Categoria"), tr("Pessoa"), tr("Tipo"), tr("Status"), "Valor original", tr("Moeda"), "Valor na moeda-base", tr("Moeda-base")],
      items.map(t => [
        t.date, t.description || "", cats.find(c => c.id === t.category_id)?.name || "",
        t.person?.name || "", TYPE_LABEL[t.type], STATUS_LABEL[t.status], t.amount, t.currency || curr,
        t.type === "transfer" ? "" : (t.base_amount ?? t.amount), t.type === "transfer" ? "" : curr,
      ]),
    );
  };

  return (
    <div className="space-y-6" data-testid="transactions-page">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight" style={{ fontFamily: "Outfit" }}>{tr("Lançamentos")}</h1>
          <p className="text-[#6B7068]">{tr("Receitas, despesas e transferências")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={handleCSV} data-testid="tx-export-csv" className="rounded-xl">
          <FileDown size={16} className="mr-1" /> {tr("CSV")}
        </Button>
        <Button asChild variant="outline" data-testid="tx-import-statement" className="rounded-xl">
          <Link to="/importar-extrato"><FileUp size={16} className="mr-1" /> {tr("Importar")}</Link>
        </Button>
        <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) setEditing(null); }}>
          <DialogTrigger asChild>
            <Button onClick={() => openNew()} data-testid="new-transaction-button" className="bg-[#061B4A] hover:bg-[#1268F4] rounded-xl">
              <Plus size={16} className="mr-1" /> {tr("Novo lançamento")}
            </Button>
          </DialogTrigger>
          <DialogContent
            className="transaction-dialog max-w-lg"
            style={{
              "--tx-visible-top": `${transactionViewport.top}px`,
              "--tx-visible-height": `${transactionViewport.height}px`,
            }}
            data-testid="new-transaction-dialog"
          >
            <DialogHeader className="transaction-dialog-header"><DialogTitle>{editing ? tr("Editar lançamento") : tr("Novo lançamento")}</DialogTitle></DialogHeader>
            <form onSubmit={submit} className="transaction-dialog-form">
              <div className="transaction-dialog-fields space-y-3">
              {!editing && <ReceiptScanner onResult={applyReceipt} initialFile={sharedReceipt} autoStart={entryMode === "escanear"} />}
              {!editing && <AIEntry onResult={applyAI} onBasicResult={applyVoice} expandInitially={entryMode === "falar"} />}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>{tr("Tipo")}</Label>
                  <Select value={form.type} onValueChange={(v) => setForm({
                    ...form,
                    type: v,
                    person_id: v === "transfer" ? "" : form.person_id,
                  })}>
                    <SelectTrigger data-testid="tx-type-select"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="income">{tr("Receita")}</SelectItem>
                      <SelectItem value="expense">{tr("Despesa")}</SelectItem>
                      <SelectItem value="transfer">{tr("Transferência")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>{tr("Status")}</Label>
                  <Select value={form.status} onValueChange={(v) => setForm({ ...form, status: v })}>
                    <SelectTrigger data-testid="tx-status-select"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="paid">{tr("Pago")}</SelectItem>
                      <SelectItem value="pending">{tr("Pendente")}</SelectItem>
                      <SelectItem value="cancelled">{tr("Cancelado")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>{tr("Data")}</Label>
                  <Input type="date" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} required data-testid="tx-date-input" />
                </div>
                <div>
                  <Label>{tr("Valor")}</Label>
                  <AmountInput value={form.amount} currency={sourceCurrency}
                    onValueChange={amount => {
                      const target = form.type === "transfer" && amount && form.exchange_rate
                        ? (Number(amount) * Number(form.exchange_rate)).toFixed(2) : form.target_amount;
                      setForm({ ...form, amount, target_amount: target });
                    }} required data-testid="tx-amount-input" />
                </div>
                <div className="col-span-2">
                  <Label>{tr("Descrição")}</Label>
                  <Input value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} placeholder={tr("Ex: Mercado, aluguel, salário")} data-testid="tx-description-input" />
                </div>
                {form.type !== "transfer" && (
                <div>
                  <Label>{tr("Moeda")}</Label>
                  <Select value={sourceCurrency} onValueChange={(value) => {
                    const selectedAccount = accs.find(account => account.id === form.account_id);
                    setForm({
                      ...form,
                      currency: value,
                      account_id: selectedAccount && selectedAccount.currency !== value ? "" : form.account_id,
                      exchange_rate: "",
                      rate_source: "automatic",
                      rate_date: "",
                      rate_estimated: false,
                    });
                  }}>
                    <SelectTrigger data-testid="tx-currency-select"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {CURRENCIES.map(currency => (
                        <SelectItem key={currency.value} value={currency.value}>{currency.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                )}
                {form.type !== "transfer" && (
                <div>
                  <Label>{tr("Categoria")}</Label>
                  <Select value={form.category_id} onValueChange={(v) => setForm({ ...form, category_id: v })}>
                    <SelectTrigger data-testid="tx-category-select"><SelectValue placeholder={tr("Selecione")} /></SelectTrigger>
                    <SelectContent>
                      {cats
                        .filter(c => {
                          const k = c.kind || "expense";
                          if (k === "both") return true;
                          return k === form.type;
                        })
                        .map(c => <SelectItem key={c.id} value={c.id}>{tr(c.name)}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                )}
                {form.type !== "transfer" && (
                <div className="col-span-2">
                  <Label>{tr("Conta")}</Label>
                  <Select value={form.account_id} onValueChange={(value) => {
                    const account = accs.find(item => item.id === value);
                    setForm({
                      ...form,
                      account_id: value,
                      currency: account?.currency || form.currency || curr,
                      exchange_rate: "",
                      rate_source: "automatic",
                      rate_date: "",
                      rate_estimated: false,
                    });
                  }}>
                    <SelectTrigger data-testid="tx-account-select"><SelectValue placeholder={tr("Selecione")} /></SelectTrigger>
                    <SelectContent>
                      {accs.map(a => <SelectItem key={a.id} value={a.id}>{tr(a.name)} ({a.currency || curr})</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                )}
                {form.type !== "transfer" && (
                <div className="col-span-2">
                  <Label>{tr("Pessoa (opcional)")}</Label>
                  <Select
                    value={form.person_id || "__none"}
                    onValueChange={(value) => setForm({
                      ...form,
                      person_id: value === "__none" ? "" : value,
                    })}
                  >
                    <SelectTrigger data-testid="tx-person-select">
                      <SelectValue placeholder={tr("Nenhuma pessoa")} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none">{tr("Nenhuma pessoa")}</SelectItem>
                      {people.map(person => (
                        <SelectItem key={person.id} value={person.id}>
                          {person.name}{person.external ? ` · ${tr("externa")}` : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-[#6B7068] mt-1">
                    {tr("Use para filtrar pagamentos e recebimentos relacionados a alguém.")}
                  </p>
                </div>
                )}
                {form.type === "transfer" && (
                <div>
                  <Label>{tr("De conta")}</Label>
                  <Select value={form.from_account_id} onValueChange={(v) => setForm({ ...form, from_account_id: v })}>
                    <SelectTrigger data-testid="tx-from-account-select"><SelectValue placeholder={tr("Origem")} /></SelectTrigger>
                    <SelectContent>
                      {accs.map(a => <SelectItem key={a.id} value={a.id}>{tr(a.name)}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                )}
                {(sourceCurrency !== targetCurrency || form.type === "transfer") && (
                <div className="col-span-2 grid grid-cols-2 gap-3 rounded-xl bg-[#F1EFE7] p-3">
                  <div>
                    <Label>Cotação ({targetCurrency} por {sourceCurrency})</Label>
                    <Input type="number" step="0.000001" value={form.exchange_rate} required data-testid="tx-exchange-rate-input"
                      onChange={e => {
                        const rate = e.target.value;
                        const target = form.type === "transfer" && rate && form.amount
                          ? (Number(form.amount) * Number(rate)).toFixed(2) : form.target_amount;
                        setRateError("");
                        setForm({
                          ...form,
                          exchange_rate: rate,
                          target_amount: target,
                          rate_source: "manual",
                          rate_estimated: false,
                        });
                      }} />
                  </div>
                  {form.type === "transfer" && (
                    <div>
                      <Label>Valor recebido ({targetCurrency})</Label>
                      <Input type="number" step="0.01" value={form.target_amount} required data-testid="tx-target-amount-input"
                        onChange={e => {
                          const target = e.target.value;
                          const rate = target && form.amount ? Number(target) / Number(form.amount) : "";
                          setForm({ ...form, target_amount: target, exchange_rate: rate ? String(rate) : "", rate_source: "manual" });
                        }} />
                    </div>
                  )}
                  {form.type !== "transfer" && convertedAmount !== null && (
                    <div className="col-span-2 rounded-lg bg-white/70 px-3 py-2 text-sm text-[#061B4A]" data-testid="tx-conversion-preview">
                      {fmtMoney(numericAmount, sourceCurrency)} ≈ {fmtMoney(convertedAmount, targetCurrency)}
                    </div>
                  )}
                  <p className="col-span-2 text-xs text-[#6B7068]">
                    {rateLoading
                      ? tr("Buscando cotação automática...")
                      : rateError
                        ? tr("Cotação automática indisponível: {error} Informe a taxa manualmente.", { error: rateError })
                        : form.rate_source === "automatic"
                          ? form.rate_estimated
                            ? tr("Estimativa com a última cotação disponível de {date}. Você pode ajustar pelo valor real do banco.", { date: fmtDate(form.rate_date) })
                            : tr("Cotação automática de {date}; ajuste pelo valor real do banco se necessário.", { date: fmtDate(form.rate_date) })
                          : tr("Cotação ajustada manualmente.")}
                  </p>
                </div>
                )}
                {form.type === "transfer" && (
                <div>
                  <Label>{tr("Para conta")}</Label>
                  <Select value={form.to_account_id} onValueChange={(v) => setForm({ ...form, to_account_id: v })}>
                    <SelectTrigger data-testid="tx-to-account-select"><SelectValue placeholder={tr("Destino")} /></SelectTrigger>
                    <SelectContent>
                      {accs.map(a => <SelectItem key={a.id} value={a.id}>{tr(a.name)}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                )}
                <div className="col-span-2">
                  <Label>{tr("Forma de pagamento")}</Label>
                  <Input value={form.payment_method} onChange={e => setForm({ ...form, payment_method: e.target.value })}
                    placeholder="Ex: Cartão de crédito" data-testid="tx-payment-input" />
                </div>
                {!editing && form.type !== "transfer" && (
                <div className="col-span-2">
                  <Label>{tr("Repetir (pagamento recorrente)")}</Label>
                  <Select value={form.repeat} onValueChange={(v) => setForm({ ...form, repeat: v })}>
                    <SelectTrigger data-testid="tx-repeat-select"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">{tr("Não repetir")}</SelectItem>
                      <SelectItem value="weekly">{tr("Semanal")}</SelectItem>
                      <SelectItem value="monthly">{tr("Mensal")}</SelectItem>
                      <SelectItem value="quarterly">{tr("Trimestral")}</SelectItem>
                      <SelectItem value="semiannual">{tr("Semestral")}</SelectItem>
                      <SelectItem value="yearly">{tr("Anual")}</SelectItem>
                    </SelectContent>
                  </Select>
                  {form.repeat !== "none" && (
                    <p className="text-xs text-[#6B7068] mt-1">{tr("Cria uma recorrência a partir desta data. Gerencie em Recorrências.")}</p>
                  )}
                </div>
                )}
                <div className="col-span-2">
                  <Label>{tr("Observações")}</Label>
                  <Textarea value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} data-testid="tx-notes-input" />
                </div>
              </div>
              </div>
              <div className="transaction-dialog-actions">
                <Button type="submit" disabled={rateLoading} data-testid="tx-submit-button" className="w-full bg-[#061B4A] hover:bg-[#1268F4] rounded-xl">
                  {rateLoading ? tr("Buscando cotação...") : editing ? tr("Salvar alterações") : tr("Salvar")}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
        </div>
      </div>

      <div className="card-soft p-4 md:p-5">
        <div className={`flex items-center justify-between ${filtersOpen ? "mb-4" : "md:mb-4"}`}>
          <button
            type="button"
            onClick={() => setFiltersOpen(value => !value)}
            aria-expanded={filtersOpen}
            data-testid="filters-toggle"
            className="flex items-center gap-2 min-h-[44px] md:min-h-0 md:pointer-events-none"
            style={{ color: "var(--text-muted)" }}
          >
            <SlidersHorizontal size={16} />
            <span className="text-xs uppercase font-medium tracking-[0.06em]">{tr("Filtros")}</span>
            {activeFilterCount > 0 && (
              <span className="rounded-full bg-[#061B4A] text-white text-[10px] font-semibold px-1.5 py-0.5">{activeFilterCount}</span>
            )}
            <ChevronDown size={16} className={`md:hidden transition-transform ${filtersOpen ? "rotate-180" : ""}`} />
          </button>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={clearFilters}
              data-testid="clear-filters-btn"
              className="inline-flex items-center gap-1 text-xs font-medium text-[#6B7068] hover:text-[#D9453B] rounded-lg px-2.5 py-1.5 hover:bg-rose-50 transition-colors"
            >
              <X size={14} /> {tr("Limpar")}
            </button>
          )}
        </div>
        <div className={`${filtersOpen ? "grid" : "hidden"} md:grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-3`} data-testid="filters-panel">
          <div>
            <label className="block text-[10px] uppercase tracking-[0.06em] font-medium mb-1.5" style={{ color: "var(--text-muted)" }}>{tr("Tipo")}</label>
            <select value={filter.type} onChange={e => setFilter({ ...filter, type: e.target.value })}
              data-testid="filter-type" className="w-full bg-white border border-[#E5E4E0] rounded-xl px-3 py-2 text-sm">
              <option value="">{tr("Todos")}</option>
              <option value="income">{tr("Receita")}</option>
              <option value="expense">{tr("Despesa")}</option>
              <option value="transfer">{tr("Transferência")}</option>
            </select>
          </div>
          <div>
            <label className="block text-[10px] uppercase tracking-[0.06em] font-medium mb-1.5" style={{ color: "var(--text-muted)" }}>{tr("Status")}</label>
            <select value={filter.status} onChange={e => setFilter({ ...filter, status: e.target.value })}
              data-testid="filter-status" className="w-full bg-white border border-[#E5E4E0] rounded-xl px-3 py-2 text-sm">
              <option value="">{tr("Todos")}</option>
              <option value="paid">{tr("Pago")}</option>
              <option value="pending">{tr("Pendente")}</option>
              <option value="cancelled">{tr("Cancelado")}</option>
            </select>
          </div>
          <div>
            <label className="block text-[10px] uppercase tracking-[0.06em] font-medium mb-1.5" style={{ color: "var(--text-muted)" }}>{tr("Categoria")}</label>
            <select value={filter.category_id} onChange={e => setFilter({ ...filter, category_id: e.target.value })}
              data-testid="filter-category" className="w-full bg-white border border-[#E5E4E0] rounded-xl px-3 py-2 text-sm">
              <option value="">{tr("Todas")}</option>
              {cats.map(c => <option key={c.id} value={c.id}>{tr(c.name)}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-[10px] uppercase tracking-[0.06em] font-medium mb-1.5" style={{ color: "var(--text-muted)" }}>{tr("Mês")}</label>
            <select value={filter.month} onChange={e => setFilter({ ...filter, month: e.target.value, year: e.target.value && !filter.year ? String(now.getFullYear()) : filter.year })}
              data-testid="filter-month" className="w-full bg-white border border-[#E5E4E0] rounded-xl px-3 py-2 text-sm">
              <option value="">{tr("Todos")}</option>
              {MONTHS.map((m, i) => <option key={i} value={i + 1}>{m}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-[10px] uppercase tracking-[0.06em] font-medium mb-1.5" style={{ color: "var(--text-muted)" }}>{tr("Ano")}</label>
            <select value={filter.year} onChange={e => setFilter({ ...filter, year: e.target.value })}
              data-testid="filter-year" className="w-full bg-white border border-[#E5E4E0] rounded-xl px-3 py-2 text-sm">
              <option value="">{tr("Todos")}</option>
              {[now.getFullYear() - 2, now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1].map(y => <option key={y} value={y}>{y}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-[10px] uppercase tracking-[0.06em] font-medium mb-1.5" style={{ color: "var(--text-muted)" }}>{tr("Carteira")}</label>
            <select value={filter.account_id} onChange={e => setFilter({ ...filter, account_id: e.target.value })}
              data-testid="filter-account" className="w-full bg-white border border-[#E5E4E0] rounded-xl px-3 py-2 text-sm">
              <option value="">{tr("Todas")}</option>
              {accs.map(a => <option key={a.id} value={a.id}>{tr(a.name)}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-[10px] uppercase tracking-[0.06em] font-medium mb-1.5" style={{ color: "var(--text-muted)" }}>{tr("Moeda")}</label>
            <select value={filter.currency} onChange={e => setFilter({ ...filter, currency: e.target.value })}
              data-testid="filter-currency" className="w-full bg-white border border-[#E5E4E0] rounded-xl px-3 py-2 text-sm">
              <option value="">{tr("Todas")}</option>
              {CURRENCIES.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
          </div>
        </div>
      </div>

      {selected.length > 0 && (
        <div className="card-soft flex items-center justify-between py-3" data-testid="bulk-action-bar">
          <span className="text-sm text-[#061B4A] font-medium">{selected.length} selecionado(s)</span>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setSelected([])} className="rounded-xl" data-testid="bulk-clear-btn">{tr("Limpar")}</Button>
            <Button onClick={() => setBulkConfirm(true)} data-testid="bulk-delete-btn" className="bg-[#D9453B] hover:bg-[#b8392f] rounded-xl">
              <Trash2 size={16} className="mr-1" /> {tr("Excluir selecionados")}
            </Button>
          </div>
        </div>
      )}

      {!isDesktop && (
        <div className="space-y-2" data-testid="tx-mobile-list">
          <div className="flex items-center gap-2">
            <label htmlFor="tx-mobile-sort" className="text-sm font-medium">{tr("Ordenar por")}</label>
            <select id="tx-mobile-sort" data-testid="tx-mobile-sort"
              className="min-w-0 flex-1 rounded-lg border border-[#E5E4E0] bg-white px-2 py-2 text-sm"
              value={sort.field ? `${sort.field}:${sort.direction}` : ""}
              onChange={event => {
                if (!event.target.value) setSort({ field: null, direction: null });
                else {
                  const [field, direction] = event.target.value.split(":");
                  setSort({ field, direction });
                }
              }}>
              <option value="">{tr("Ordem original")}</option>
              {SORT_FIELDS.flatMap(field => [
                <option key={`${field}:asc`} value={`${field}:asc`}>{tr(SORT_LABELS[field])} ↑</option>,
                <option key={`${field}:desc`} value={`${field}:desc`}>{tr(SORT_LABELS[field])} ↓</option>,
              ])}
            </select>
          </div>
          {items.length === 0 && (
            <div className="card-soft text-center py-12 text-[#6B7068]">{tr("Nenhum lançamento")}</div>
          )}
          {sortedItems.map(t => {
            const cat = cats.find(c => c.id === t.category_id);
            return (
              <div key={t.id} data-testid={`tx-row-${t.id}`}
                className={`card-soft p-3 ${t.overdue ? "bg-red-50/60" : ""}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-medium text-[#1A1C1A] truncate">{t.description || "—"}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-[#6B7068]">
                      {cat && (
                        <span className="inline-flex items-center gap-1">
                          <span className="w-2 h-2 rounded-full" style={{ backgroundColor: themed(cat.color) }} />{tr(cat.name)}
                        </span>
                      )}
                      {cat && <span aria-hidden="true">·</span>}
                      <span>{fmtDate(t.date)}</span>
                      {t.person?.name && <><span aria-hidden="true">·</span><span>{t.person.name}</span></>}
                    </div>
                  </div>
                  <div className={`text-right font-semibold whitespace-nowrap ${amountClass(t)}`}>
                    {renderAmount(t)}
                  </div>
                </div>
                <div className="mt-2 flex items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1">
                    <span className={`pill pill-${t.status}`}>{STATUS_LABEL[t.status]}</span>
                    {renderBadges(t)}
                  </div>
                  <div className="flex items-center -mr-1.5 shrink-0">{renderActions(t)}</div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {isDesktop && (
      <div className="card-soft overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="bg-[#F1EFE7] text-[#6B7068]">
            <tr>
              <th className="py-3 px-4 w-10">
                <input type="checkbox" checked={allSelected} onChange={toggleSelectAll}
                  data-testid="bulk-select-all" className="accent-[#061B4A] w-4 h-4 cursor-pointer"
                  disabled={selectableIds().length === 0} />
              </th>
              <th scope="col" aria-sort={sort.field === "date" ? (sort.direction === "asc" ? "ascending" : "descending") : "none"} className="text-left py-3 px-4">{sortHeader("date")}</th>
              <th scope="col" aria-sort={sort.field === "description" ? (sort.direction === "asc" ? "ascending" : "descending") : "none"} className="text-left py-3 px-4">{sortHeader("description")}</th>
              <th scope="col" aria-sort={sort.field === "category" ? (sort.direction === "asc" ? "ascending" : "descending") : "none"} className="text-left py-3 px-4">{sortHeader("category")}</th>
              <th scope="col" aria-sort={sort.field === "person" ? (sort.direction === "asc" ? "ascending" : "descending") : "none"} className="text-left py-3 px-4">{sortHeader("person")}</th>
              <th scope="col" aria-sort={sort.field === "type" ? (sort.direction === "asc" ? "ascending" : "descending") : "none"} className="text-left py-3 px-4">{sortHeader("type")}</th>
              <th scope="col" aria-sort={sort.field === "status" ? (sort.direction === "asc" ? "ascending" : "descending") : "none"} className="text-left py-3 px-4">{sortHeader("status")}</th>
              <th scope="col" aria-sort={sort.field === "amount" ? (sort.direction === "asc" ? "ascending" : "descending") : "none"} className="text-right py-3 px-4">{sortHeader("amount")}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {items.length === 0 && (
              <tr><td colSpan={9} className="text-center py-12 text-[#6B7068]">{tr("Nenhum lançamento")}</td></tr>
            )}
            {sortedItems.map(t => {
              const cat = cats.find(c => c.id === t.category_id);
              return (
                <tr key={t.id} className={`border-b border-[#E5E4E0] ${t.overdue ? "bg-red-50/60" : ""} ${selected.includes(t.id) ? "bg-[#F1EFE7]" : ""}`} data-testid={`tx-row-${t.id}`}>
                  <td className="py-3 px-4">
                    {t.editable !== false ? (
                      <input type="checkbox" checked={selected.includes(t.id)} onChange={() => toggleSelect(t.id)}
                        data-testid={`tx-select-${t.id}`} className="accent-[#061B4A] w-4 h-4 cursor-pointer" />
                    ) : null}
                  </td>
                  <td className="py-3 px-4">{fmtDate(t.date)}</td>
                  <td className="py-3 px-4 font-medium">
                    <div className="flex items-center gap-2">
                      <span>{t.description || "—"}</span>
                      {renderBadges(t)}
                    </div>
                  </td>
                  <td className="py-3 px-4">
                    {cat ? <span className="inline-flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full" style={{ backgroundColor: themed(cat.color) }} />{tr(cat.name)}
                    </span> : "—"}
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap">{t.person?.name || "—"}</td>
                  <td className="py-3 px-4">{TYPE_LABEL[t.type]}</td>
                  <td className="py-3 px-4">
                    <span className={`pill pill-${t.status}`}>{STATUS_LABEL[t.status]}</span>
                  </td>
                  <td className={`py-3 px-4 text-right font-medium ${amountClass(t)}`}>
                    {renderAmount(t)}
                  </td>
                  <td className="py-3 px-4">
                    <div className="flex gap-1 justify-end items-center">
                      {renderActions(t)}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      )}

      <ConfirmDialog
        open={!!confirmDel}
        onOpenChange={(v) => !v && setConfirmDel(null)}
        title={tr("Excluir lançamento?")}
        description={confirmDel ? tr("{item}. Esta ação não pode ser desfeita.", { item: `"${confirmDel.description || tr("Sem descrição")}" - ${fmtMoney(confirmDel.amount, confirmDel.currency || curr)}` }) : ""}
        onConfirm={remove}
        testId="tx-confirm-delete"
      />

      <ConfirmDialog
        open={bulkConfirm}
        onOpenChange={setBulkConfirm}
        title={tr("Excluir selecionados?")}
        description={tr("{count} lançamento(s) serão excluídos permanentemente. Esta ação não pode ser desfeita.", { count: selected.length })}
        onConfirm={bulkDelete}
        testId="tx-bulk-confirm-delete"
      />
    </div>
  );
}
