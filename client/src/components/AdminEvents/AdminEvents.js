import React, {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Box,
  Tooltip,
  Typography,
  Drawer,
  Chip,
  useTheme,
  useMediaQuery,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Checkbox,
  CircularProgress,
  Stack,
} from "@mui/material";
import { DataGrid } from "@mui/x-data-grid";
import moment from "moment";
import { useDispatch, useSelector } from "react-redux";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import {
  fetchAllEvents,
  fetchEventById,
  selectAllEvents,
  selectEventsStatus,
} from "../../features/events/eventSlice";
import { CollapseAlert } from "../CollapseAlert/CollapseAlert";
import EmptyOverlay from "../EmptyOverlay/EmptyOverlay";
import AdminSectionHeader from "../AdminSectionHeader/AdminSectionHeader";
import AdminSummaryCards from "../AdminSummaryCards/AdminSummaryCards";
import DetailDrawerHeader from "../DetailDrawerHeader/DetailDrawerHeader";
import AdminTableControls from "../AdminTableControls/AdminTableControls";
import api from "../../services/api";
import { loadSpreadsheet } from "../../utils/loadSpreadsheet";
import { formatEventTimestamp, getEventTimeZone } from "../../utils/timestamps";
import {
  getEventPaidTotal,
  getEventPaymentTotal,
  getRequiredBartenderCount,
} from "../../utils/eventSummary";

const DetailedEventForm = lazy(() =>
  import("../DetailedEventForm/DetailedEventForm")
);

// This screen is an operations overview. Detailed editing stays delegated to
// DetailedEventForm; summary policy and table/export projections live here.

// Map common IANA zones to short US-style timezone abbreviations for exports.
// Event timestamps remain ISO values; this helper changes display text only.
const tzAbbr = (tz) => {
  const z = (tz || "").toLowerCase();
  if (
    /new_york|detroit|indiana|toronto|america\/(new_york|detroit|indiana|toronto|kentucky|louisville|monticello)/.test(
      z
    ) ||
    z.includes("eastern") ||
    z.includes("est")
  )
    return "EST";
  if (
    /chicago|mexico_city|winnipeg|america\/(chicago|mexico_city|winnipeg)/.test(
      z
    ) ||
    z.includes("central") ||
    z.includes("cst")
  )
    return "CST";
  if (
    /denver|phoenix|edmonton|america\/(denver|phoenix|edmonton)/.test(z) ||
    z.includes("mountain") ||
    z.includes("mst")
  )
    return "MST";
  if (
    /los_angeles|vancouver|america\/(los_angeles|vancouver)/.test(z) ||
    z.includes("pacific") ||
    z.includes("pst")
  )
    return "PST";
  if (z.includes("alaska")) return "AKST";
  if (z.includes("hawaii") || z.includes("honolulu")) return "HST";
  // Fall back to system’s local TZ short name or blank
  try {
    return (
      new Intl.DateTimeFormat([], { timeZoneName: "short" })
        .formatToParts(new Date())
        .find((p) => p.type === "timeZoneName")?.value || ""
    );
  } catch {
    return "";
  }
};

const STATUS_COLORS = {
  submitted: "info",
  pending: "warning",
  awaiting_response: "warning",
  bidding: "primary",
  selecting: "primary",
  ready_to_assign: "secondary",
  confirmed: "success",
  reminder_sent: "info",
  in_progress: "info",
  completed: "success",
  closed: "default",
  canceled: "error",
};

const formatLabel = (value) => {
  if (!value) return "—";
  const overrides = {
    in_progress: "In Progress",
    ready_to_assign: "Ready To Assign",
    awaiting_response: "Awaiting Response",
    reminder_sent: "Reminder Sent",
    cocktail_bar: "Cocktail Bar",
    beer_wine: "Beer & Wine",
    full_bar: "Full Bar",
    signature_cocktail: "Signature Cocktail Bar",
    non_alcoholic: "Mocktail / Non-Alcoholic",
  };
  const raw = String(value).trim();
  if (overrides[raw]) return overrides[raw];
  return raw
    .replace(/[_-]+/g, " ")
    .split(" ")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
};

const statusIs = (event, statuses) =>
  statuses.includes(String(event?.status || "").toLowerCase());

// Older event records use several payment field names. These accessors provide
// one compatibility boundary for cards, filters, exports, and drawer summaries.
const getPaymentTotal = (event) =>
  getEventPaymentTotal(event);
const getPaidTotal = getEventPaidTotal;
const getPaymentBalance = (event) =>
  Math.max(getPaymentTotal(event) - getPaidTotal(event), 0);
const getPaymentCredit = (event) =>
  Math.max(getPaidTotal(event) - getPaymentTotal(event), 0);
const fmtMoney = (value) => `$${(Number(value) || 0).toFixed(2)}`;
const getNeededBartenders = (event) => getRequiredBartenderCount(event);
const getAssignedBartenders = (event) => Number(event?.counts?.assigned) || 0;
const getPendingBartenders = (event) =>
  Math.max(0, getNeededBartenders(event) - getAssignedBartenders(event));
const isStaffingActive = (event) =>
  statusIs(event, ["ready_to_assign", "bidding", "selecting", "confirmed"]);
const isUnderstaffed = (event) =>
  isStaffingActive(event) &&
  getNeededBartenders(event) > 0 &&
  getAssignedBartenders(event) < getNeededBartenders(event);
const STAT_FILTERS = {
  // Each definition drives both a summary card and its corresponding table
  // filter, which keeps displayed counts consistent with visible rows.
  all: {
    label: "All Events",
    description: "Every event",
    matches: () => true,
  },
  confirmation: {
    label: "Need Confirmation",
    description: "Submitted / awaiting response",
    matches: (event) =>
      statusIs(event, ["submitted", "pending", "awaiting_response"]),
  },
  assignment: {
    label: "Need Assignment",
    description: "Ready / selecting bartenders",
    matches: (event) =>
      statusIs(event, ["ready_to_assign", "bidding", "selecting"]),
  },
  understaffed: {
    label: "Understaffed",
    description: "Assigned below needed",
    matches: isUnderstaffed,
  },
  payment: {
    label: "Need Payment",
    description: "Balance remaining",
    matches: (event) =>
      getPaymentTotal(event) > 0 && getPaymentBalance(event) > 0,
  },
  paid: {
    label: "Paid",
    description: "No balance remaining",
    matches: (event) =>
      getPaymentTotal(event) > 0 && getPaymentBalance(event) <= 0,
  },
};

const AdminEvents = () => {
  const dispatch = useDispatch();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const is750OrLess = useMediaQuery("(max-width:750px)");
  const is1000OrLess = useMediaQuery("(max-width:1000px)");
  const isTwoCardsOrLess = useMediaQuery(theme.breakpoints.down("md"));
  const isThreeCardsOrLess = useMediaQuery(theme.breakpoints.down("xl"));

  const all = useSelector(selectAllEvents);
  const status = useSelector(selectEventsStatus);

  const [selected, setSelected] = useState(null);
  const [alert, setAlert] = useState(null);
  const [activeStat, setActiveStat] = useState(searchParams.get("filter") || "all");
  const [invoiceEvent, setInvoiceEvent] = useState(null);
  const [sendingInvoice, setSendingInvoice] = useState(false);
  const [invoiceFullDetail, setInvoiceFullDetail] = useState(true);
  const [invoiceLoading, setInvoiceLoading] = useState(false);
  const [invoicePreview, setInvoicePreview] = useState(null);
  const [search, setSearch] = useState(searchParams.get("q") || "");
  const detailsLoadGeneration = useRef(0);
  const closingEventId = useRef(null);

  const eventRoute = useMemo(() => {
    const parts = location.pathname.split("/").filter(Boolean);
    if (parts[0] !== "admin" || parts[1] !== "events") return {};
    return { eventId: parts[2], tab: parts[3] };
  }, [location.pathname]);
  const tabSegments = useMemo(() => ["confirm-info", "questions", "cost-details", "payment", "review"], []);
  const defaultStep = useCallback((event) => {
    const value = String(event?.status || "");
    if (["submitted", "pending"].includes(value)) return 0;
    if (value === "awaiting_response") return 1;
    if (["confirmed", "ready_to_assign", "bidding", "selecting", "reminder_sent", "in_progress"].includes(value)) return 3;
    if (["completed", "closed", "canceled"].includes(value)) return 4;
    return 2;
  }, []);

  // Selectors normally return an array, but normalizing here keeps the admin
  // surface resilient while the initial request is unresolved.
  const eventsData = useMemo(() => (Array.isArray(all) ? all : []), [all]);
  const filteredEventsData = useMemo(() => {
    const stat = STAT_FILTERS[activeStat] || STAT_FILTERS.all;
    const term = search.trim().toLowerCase();
    return eventsData.filter((event) => {
      if (!stat.matches(event)) return false;
      if (!term) return true;
      return [
        event.shortCode,
        event.type,
        event.status,
        event.contact?.fullName,
        event.contact?.email,
        event.contact?.phone,
        event.location?.formatted,
        event.location?.city,
        event.location?.state,
        event.location?.zipcode,
      ]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(term));
    });
  }, [activeStat, eventsData, search]);

  const eventStats = useMemo(
    () =>
      Object.entries(STAT_FILTERS).map(([key, stat]) => ({
        key,
        ...stat,
        count: eventsData.filter(stat.matches).length,
      })),
    [eventsData]
  );

  const fetchAllData = useCallback(() => {
    dispatch(fetchAllEvents({}));
  }, [dispatch]);

  useEffect(() => {
    fetchAllData();
  }, [fetchAllData]);

  const handleRefresh = () => {
    setAlert({ message: "Refreshed successfully!", severity: "success" });
    fetchAllData();
  };

  const handleView = async (row) => {
    if (!row?._id) return;
    const fullEvent = await dispatch(fetchEventById(row._id)).unwrap();
    setSelected(fullEvent);
    navigate(`/admin/events/${row._id}/${tabSegments[defaultStep(fullEvent)]}${location.search}`);
  };

  const handleOpenInvoiceDialog = async (row) => {
    if (!row?._id) return;
    setInvoiceFullDetail(true);
    setInvoicePreview(null);
    setInvoiceEvent(row);
    setInvoiceLoading(true);
    try {
      // Refresh the event rather than relying on a potentially stale table row.
      const fullEvent = await dispatch(fetchEventById(row._id)).unwrap();
      setInvoiceEvent(fullEvent);
      const previewResponse = await api.get(`/events/${row._id}/invoice-preview`);
      if (!previewResponse.data?.success || !previewResponse.data?.data) throw new Error('Invoice preview unavailable');
      setInvoicePreview(previewResponse.data.data);
    } catch {
      setAlert({ message: "Unable to refresh invoice details. Please try again.", severity: "error" });
      setInvoiceEvent(null);
    } finally {
      setInvoiceLoading(false);
    }
  };

  const handleSendInvoice = async () => {
    if (!invoiceEvent?._id) return;
    setSendingInvoice(true);
    setAlert(null);
    try {
      // The server renders and sends the authoritative invoice. The client
      // intentionally sends no calculated totals.
      const current = await api.get(`/events/${invoiceEvent._id}/invoice-preview`);
      const preview = current.data?.data;
      if (!preview || !invoicePreview || Math.round(preview.total * 100) !== Math.round(invoicePreview.total * 100) || Math.round(preview.paid * 100) !== Math.round(invoicePreview.paid * 100)) {
        setInvoicePreview(preview || null);
        throw new Error('Invoice amounts changed. Review the updated totals before sending.');
      }
      const res = await api.post(`/events/${invoiceEvent._id}/send-invoice`, { fullDetail: invoiceFullDetail });
      setAlert({
        message: res?.data?.message || "Invoice sent successfully.",
        severity: "success",
      });
      setInvoiceEvent(null);
      fetchAllData();
    } catch (err) {
      setAlert({
        message: err?.response?.data?.message || err?.message || "Failed to send invoice.",
        severity: "error",
      });
    } finally {
      setSendingInvoice(false);
    }
  };

  const handleCloseDetails = () => {
    // Invalidate any route-driven fetch that was already in flight. Without
    // this guard, its completion can restore `selected` after the drawer has
    // closed and make the drawer appear to reopen by itself.
    detailsLoadGeneration.current += 1;
    closingEventId.current = eventRoute.eventId || selected?._id || null;
    setSelected(null);
    // Replace the deep event URL so Back and the close button both land on the
    // event list instead of immediately reopening the same routed drawer.
    navigate("/admin/events", { replace: true });
  };

  useEffect(() => {
    const loadGeneration = ++detailsLoadGeneration.current;
    // Supporting eventId in the URL makes links from alerts and other admin
    // modules open the same drawer without duplicating an event-detail route.
    const eventId = eventRoute.eventId || searchParams.get("eventId");
    if (!eventId) {
      closingEventId.current = null;
      return;
    }
    if (closingEventId.current === eventId || selected?._id === eventId) return;
    dispatch(fetchEventById(eventId))
      .unwrap()
      .then((fullEvent) => {
        if (detailsLoadGeneration.current !== loadGeneration) return;
        setSelected(fullEvent);
        if (!eventRoute.tab) navigate(`/admin/events/${eventId}/${tabSegments[defaultStep(fullEvent)]}${location.search}`, { replace: true });
      })
      .catch(() => {
        if (detailsLoadGeneration.current !== loadGeneration) return;
        setAlert({
          message: "We could not open that event from the link.",
          severity: "error",
        });
        navigate(`/admin/events${location.search}`, { replace: true });
      });
  }, [defaultStep, dispatch, eventRoute.eventId, eventRoute.tab, location.search, navigate, searchParams, selected?._id, tabSegments]);

  useEffect(() => {
    if (eventRoute.tab && !tabSegments.includes(eventRoute.tab)) {
      setAlert({ message: "That event step is not supported.", severity: "warning" });
      navigate(`/admin/events/${eventRoute.eventId}${location.search}`, { replace: true });
    }
  }, [eventRoute.eventId, eventRoute.tab, location.search, navigate, tabSegments]);

  useEffect(() => {
    const next = new URLSearchParams(searchParams);
    search ? next.set("q", search) : next.delete("q");
    activeStat !== "all" ? next.set("filter", activeStat) : next.delete("filter");
    if (next.toString() !== searchParams.toString()) setSearchParams(next, { replace: true });
  }, [activeStat, search, searchParams, setSearchParams]);

  const handleDownloadExcel = async () => {
    const XLSX = await loadSpreadsheet();
    // Export the currently filtered view so the downloaded counts match what
    // the administrator reviewed on screen.
    const worksheet = XLSX.utils.json_to_sheet(
      filteredEventsData.map((event) => ({
        "Event #": event.shortCode || "",
        Type: formatLabel(event.type),
        Address: event.location?.formatted || "",
        City: event.location?.city || "",
        State: event.location?.state || "",
        Zipcode: event.location?.zipcode || "",
        "Start UTC": event.startAt ? new Date(event.startAt).toISOString() : "",
        "End UTC": event.endAt ? new Date(event.endAt).toISOString() : "",
        "Event Start": formatEventTimestamp(event, event.startAt),
        "Event End": formatEventTimestamp(event, event.endAt),
        Timezone: getEventTimeZone(event),
        Status: formatLabel(event.status),
        Needed: getNeededBartenders(event),
        Accepted: getAssignedBartenders(event),
        Pending: getPendingBartenders(event),
        "Staffing Risk": isUnderstaffed(event) ? "Understaffed" : "On track",
        "Paid Total": getPaidTotal(event),
        Balance: getPaymentBalance(event),
      }))
    );
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Events");
    XLSX.writeFile(workbook, "Events.xlsx");
  };

  const columns = [
    {
      field: "shortCode",
      headerName: "EventID",
      width: 125,
      minWidth: 110,
    },

    {
      field: "startAt",
      headerName: "Date Arrives",
      minWidth: 175,
      flex: 0.9,
      // DataGrid sorts the underlying Date while rendering a friendly label.
      valueGetter: (_value, row) =>
        row?.startAt ? new Date(row.startAt) : null,
      sortComparator: (v1, v2) => {
        const t1 = v1 ? new Date(v1).getTime() : 0;
        const t2 = v2 ? new Date(v2).getTime() : 0;
        return t1 - t2;
      },
      renderCell: (params) => {
        const row = params.row;
        if (!row?.startAt) {
          return <Typography variant="body2">—</Typography>;
        }
        return (
          <Typography variant="body2">
            {moment(row.startAt).format("MMM D, YYYY • h:mm a")}
          </Typography>
        );
      },
    },

    {
      field: "type",
      headerName: "Event Type",
      minWidth: 140,
      flex: 0.6,
      renderCell: (params) => (
        <Typography variant="body2">{formatLabel(params?.value)}</Typography>
      ),
    },

    {
      field: "location",
      headerName: "Location",
      minWidth: 200,
      flex: 1.2,
      valueGetter: (_value, row) => row?.location ?? "",
      renderCell: (params) => (
        <Typography
          variant="body2"
          sx={{
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {params?.row?.location?.city
            ? `${params.row.location.city}, ${params.row.location.state} ${params.row.location.zipcode}`
            : "—"}
        </Typography>
      ),
    },

    {
      field: "status",
      headerName: "Status",
      width: 160,
      renderCell: (params) => {
        const raw = params?.value;
        const label = formatLabel(raw);
        const color = STATUS_COLORS[raw] || "default";

        return (
          <Chip size="small" label={label} color={color} variant="filled" />
        );
      },
    },

    {
      field: "staffing",
      headerName: "Staffing",
      width: 145,
      sortable: false,
      valueGetter: (_value, row) =>
        `${getAssignedBartenders(row)}/${getNeededBartenders(row)}`,
      renderCell: (params) => {
        const row = params.row;
        const needed = getNeededBartenders(row);
        const assigned = getAssignedBartenders(row);
        const understaffed = isUnderstaffed(row);

        return (
          <Chip
            size="small"
            color={understaffed ? "warning" : "success"}
            label={`${assigned}/${needed || 0} staffed`}
          />
        );
      },
    },

    {
      field: "actions",
      headerName: "Actions",
      width: 190,
      sortable: false,
      filterable: false,
      renderCell: (params) => (
        <Stack direction="row" spacing={1}>
          <Tooltip title="View details">
            <Button
              size="small"
              variant="outlined"
              onClick={() => params?.row && handleView(params.row)}
              disabled={!params?.row}
              sx={{
                borderColor: "var(--primary-color)",
                color: "var(--primary-color)",
                whiteSpace: "nowrap",
              }}
            >
              Review
            </Button>
          </Tooltip>
          <Tooltip title="Send current invoice to the main contact">
            <Button
              size="small"
              variant="outlined"
              onClick={() => handleOpenInvoiceDialog(params.row)}
              disabled={!params?.row}
              sx={{
                borderColor: "var(--primary-color)",
                color: "var(--primary-color)",
                whiteSpace: "nowrap",
              }}
            >
              Invoice
            </Button>
          </Tooltip>
        </Stack>
      ),
    },
  ];

  const handleEventStepChange = useCallback((step) => {
    if (!selected?._id || tabSegments[step] === eventRoute.tab) return;
    navigate(`/admin/events/${selected._id}/${tabSegments[step]}${location.search}`);
  }, [eventRoute.tab, location.search, navigate, selected?._id, tabSegments]);

  return (
    <Box>
      <Box sx={{ mb: 2 }}>
        <AdminSectionHeader
          title="Events"
          subtitle="Manage event bookings, customer follow-ups, bartender assignment status, and payment readiness."
          onRefresh={handleRefresh}
          onDownload={handleDownloadExcel}
        />
      </Box>

      {alert && (
        <CollapseAlert
          message={alert.message}
          open
          severity={alert.severity}
          onClose={() => setAlert(null)}
        />
      )}

      <AdminSummaryCards
        cards={eventStats}
        selectedKey={activeStat}
        onSelect={setActiveStat}
      />

      <AdminTableControls
        search={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search event code, contact, status, type, or location..."
      />

      <Box sx={{ height: 520, width: "100%", minWidth: 0, overflowX: "auto" }}>
        <DataGrid
          rows={filteredEventsData}
          columns={columns}
          getRowId={(row) => row?._id ?? row?.id ?? String(Math.random())}
          pageSize={10}
          rowsPerPageOptions={[10, 25, 50]}
          loading={status === "loading"}
          columnVisibilityModel={{
            startAt: !isTwoCardsOrLess,
            type: !isThreeCardsOrLess,
            location: !isThreeCardsOrLess,
            status: !is750OrLess,
            staffing: !is1000OrLess,
          }}
          disableSelectionOnClick
          slots={{
            noRowsOverlay: () => (
              <EmptyOverlay message="No events match this filter." />
            ),
          }}
          // Retain the legacy prop until every deployment uses the slots API.
          components={{
            NoRowsOverlay: () => (
              <EmptyOverlay message="No events match this filter." />
            ),
          }}
          sx={{
            "& .MuiDataGrid-columnHeaderTitle": { width: "100%" },
            "& .MuiDataGrid-columnHeaders": { textAlign: "center" },
            "& .MuiDataGrid-cell": {
              display: "flex",
              alignItems: "center",
              textAlign: "left",
            },
          }}
        />
      </Box>

      <Drawer
        anchor="right"
        open={!!selected}
        onClose={handleCloseDetails}
        PaperProps={{ sx: { width: isMobile ? "90%" : 720, p: 0 } }}
      >
        {selected && (
          <Box sx={{ display: "flex", flexDirection: "column", height: "100%" }}>
            <DetailDrawerHeader
              title={selected.shortCode || "Event Details"}
              summary={
                isUnderstaffed(selected)
                  ? "This event needs staffing attention before it is fully covered."
                  : getPaymentBalance(selected) > 0
                    ? "This event has a customer balance due. Review payment readiness before final closeout."
                    : getPaymentCredit(selected) > 0
                      ? "This event is overpaid. The excess is tracked as a customer credit; a refund is optional, not required."
                    : "This event is staffed or on track. Review details before making changes."
              }
              statusChip={
                <Chip
                  size="small"
                  label={formatLabel(selected.status)}
                  color={
                    isUnderstaffed(selected)
                      ? "warning"
                      : getPaymentBalance(selected) > 0
                        ? "info"
                        : "success"
                  }
                />
              }
              facts={[
                {
                  label: "When",
                  value: selected.startAt
                    ? moment(selected.startAt).format("MMM D, YYYY h:mm A")
                    : "Not scheduled",
                },
                {
                  label: "Staffing",
                  value: `${getAssignedBartenders(selected)}/${getNeededBartenders(selected)}`,
                },
                { label: "Paid", value: fmtMoney(getPaidTotal(selected)) },
                { label: "Balance", value: fmtMoney(getPaymentBalance(selected)) },
                ...(getPaymentCredit(selected) > 0
                  ? [{ label: "Credit", value: fmtMoney(getPaymentCredit(selected)) }]
                  : []),
              ]}
              lastUpdated={
                selected.updatedAt
                  ? `Last updated ${moment(selected.updatedAt).format("MMM D, YYYY h:mm A")}`
                  : "Last updated not recorded"
              }
              onClose={handleCloseDetails}
            />
            <Box sx={{ flex: 1, overflowY: "auto", p: 2 }}>
              <Suspense
                fallback={
                  <Box
                    sx={{ display: "grid", minHeight: 320, placeItems: "center" }}
                  >
                    <CircularProgress aria-label="Loading event form" />
                  </Box>
                }
              >
                <DetailedEventForm
                  event={selected}
                  readOnly={false}
                  onClose={handleCloseDetails}
                  initialStep={eventRoute.tab ? tabSegments.indexOf(eventRoute.tab) : defaultStep(selected)}
                  onStepChange={handleEventStepChange}
                  onSaved={async (updated) => {
                    // Re-read the persisted invoice snapshot after every save,
                    // rather than trusting a locally computed draft or stale row.
                    if (updated?._id) {
                      try {
                        const saved = await dispatch(fetchEventById(updated._id)).unwrap();
                        setSelected(saved);
                      } catch {
                        setSelected(updated);
                        setAlert({ message: "Saved, but unable to refresh the balance. Reopen the event before invoicing.", severity: "warning" });
                      }
                    } else {
                      setSelected(null);
                    }
                    fetchAllData();
                  }}
                />
              </Suspense>
            </Box>
          </Box>
        )}
      </Drawer>

      <Dialog
        open={!!invoiceEvent}
        onClose={() => (sendingInvoice ? null : setInvoiceEvent(null))}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle>Send Current Invoice?</DialogTitle>
        <DialogContent dividers>
          <Stack spacing={1}>
            <Typography>
              Send the current invoice for{" "}
              <strong>{invoiceEvent?.shortCode || "this event"}</strong> to the
              main contact?
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Recipient:{" "}
              {invoiceEvent?.contact?.email ||
                invoiceEvent?.contact?.fullName ||
                "No main contact email found"}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Invoice total: <strong>{invoicePreview ? fmtMoney(invoicePreview.total) : "Loading..."}</strong>
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Total paid (net of refunds): <strong>{invoicePreview ? fmtMoney(invoicePreview.paid) : "Loading..."}</strong>
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Remaining balance: <strong>{invoicePreview ? fmtMoney(invoicePreview.balance) : "Loading..."}</strong>
            </Typography>
            {invoicePreview && Math.abs(invoicePreview.adjustment) >= 0.01 && (
              <Typography variant="caption" color="text.secondary">
                Saved invoice includes {fmtMoney(invoicePreview.adjustment)} in discounts or billing adjustments relative to base charges.
              </Typography>
            )}
            <FormControlLabel
              control={<Checkbox checked={invoiceFullDetail} onChange={(e) => setInvoiceFullDetail(e.target.checked)} />}
              label="Give out full detail (itemized prices, fees, discounts, and payment summary)"
            />
            {invoiceLoading && <Typography variant="body2">Refreshing invoice information...</Typography>}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button
            onClick={() => setInvoiceEvent(null)}
            disabled={sendingInvoice}
            sx={{ color: "var(--primary-color)" }}
          >
            Cancel
          </Button>
          <Button
            variant="contained"
            onClick={handleSendInvoice}
            disabled={sendingInvoice || invoiceLoading || !invoicePreview || !invoiceEvent?.contact?.email}
            sx={{
              backgroundColor: "var(--primary-color)",
              "&:hover": { backgroundColor: "#5f001f" },
            }}
          >
            {sendingInvoice ? "Sending..." : "Send Invoice"}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default AdminEvents;
