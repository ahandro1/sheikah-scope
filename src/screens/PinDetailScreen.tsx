import React, { useEffect, useRef, useState } from 'react';
import {
  Modal,
  View,
  Text,
  TextInput,
  Image,
  Pressable,
  StyleSheet,
  ScrollView,
  Alert,
  Linking,
  Animated,
  PanResponder,
  Dimensions,
} from 'react-native';
import type { Pin } from '../store/pins';
import { shareToCalTopo, copyCoordinates, calTopoViewUrl } from '../lib/caltopo';
import { buildPinReport, writeDiagnostic } from '../lib/diagnostics';
import { destinationPoint } from '../lib/geo';

const PIN_COLORS = ['#E8C266', '#7FB3D5', '#8FBF6F', '#D97D6C', '#B98FD1', '#5FBFB3'];

const MIN_MANUAL_DISTANCE_M = 50;
const MAX_MANUAL_DISTANCE_M = 30000;
const DISTANCE_STEPS_M = [-1000, -100, -10, 10, 100, 1000];

interface PinDetailScreenProps {
  pin: Pin | null;
  visible: boolean;
  adjusting: boolean;
  onClose: () => void;
  onRename: (label: string) => void;
  onColorChange: (color: string) => void;
  onDelete: () => void;
  onStartAdjust: () => void;
  onStopAdjust: () => void;
  /**
   * Recompute the pin's position along its original bearing at a manually
   * chosen distance. Optional with a no-op default so this screen keeps
   * working for any parent that hasn't wired it yet.
   *
   * INTEGRATOR NOTE (MapScreen.tsx is not owned by this change): wire this
   * identically to WaypointsScreen's handleMovePin below — i.e.
   *   onMovePin={(lat, lon, distanceM) => {
   *     if (selectedPinId) updatePin(selectedPinId, { lat, lon, distanceM });
   *   }}
   * passed into MapScreen's <PinDetailScreen /> alongside the existing props.
   */
  onMovePin?: (lat: number, lon: number, distanceM: number) => void;
}

// In-progress "report inaccurate pin" wizard state, keyed by pinId, kept at
// module scope so it survives the sheet collapsing into the adjust-mode
// banner (adjusting=true unmounts nothing here, but this also protects
// against the parent remounting PinDetailScreen while the user is mid-flow).
interface PendingReport {
  computedLat: number;
  computedLon: number;
}
const pendingReports = new Map<string, PendingReport>();

function formatCoord(value: number): string {
  return value.toFixed(6);
}

function formatDate(ms: number): string {
  const d = new Date(ms);
  return d.toLocaleString();
}

const DISMISS_THRESHOLD = 120;
const DISMISS_VELOCITY = 1.2;
const SHEET_OFFSCREEN_DISTANCE = Dimensions.get('window').height;

export default function PinDetailScreen({
  pin,
  visible,
  adjusting,
  onClose,
  onRename,
  onColorChange,
  onDelete,
  onStartAdjust,
  onStopAdjust,
  onMovePin = () => {},
}: PinDetailScreenProps) {
  const [editingLabel, setEditingLabel] = useState(false);
  const [draftLabel, setDraftLabel] = useState('');
  const [copied, setCopied] = useState(false);

  // "Report inaccurate pin" wizard: step 1 (no report in progress) shows the
  // explainer + a button that snapshots the pin's CURRENT lat/lon as
  // `computed` and hands off to Adjust mode. Step 2 (report in progress)
  // shows a note field + "Finish report", which uses the pin's (now-dragged)
  // lat/lon as `corrected`.
  const [reportNote, setReportNote] = useState('');
  const [reportSubmitting, setReportSubmitting] = useState(false);
  const pendingReport = pin ? pendingReports.get(pin.id) ?? null : null;

  // Manual range stepper: distance is derived from the pin whenever it's not
  // actively being edited, so it stays correct if the pin changes underneath
  // (e.g. a report-wizard adjust just landed).
  const [manualDistanceM, setManualDistanceM] = useState<number | null>(null);

  const translateY = useRef(new Animated.Value(0)).current;

  const resetSheetPosition = () => {
    translateY.setValue(0);
  };

  const dismissSheet = () => {
    Animated.timing(translateY, {
      toValue: SHEET_OFFSCREEN_DISTANCE,
      duration: 220,
      useNativeDriver: true,
    }).start(() => {
      resetSheetPosition();
      onClose();
    });
  };

  const springBack = () => {
    Animated.spring(translateY, {
      toValue: 0,
      useNativeDriver: true,
      bounciness: 4,
    }).start();
  };

  const panResponder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_evt, gestureState) => {
        return Math.abs(gestureState.dy) > 4 && Math.abs(gestureState.dy) > Math.abs(gestureState.dx);
      },
      onPanResponderMove: (_evt, gestureState) => {
        // Clamp upward drag so the sheet can't be pulled above its resting position.
        const dy = gestureState.dy < 0 ? gestureState.dy * 0.2 : gestureState.dy;
        translateY.setValue(dy);
      },
      onPanResponderRelease: (_evt, gestureState) => {
        if (gestureState.dy > DISMISS_THRESHOLD || gestureState.vy > DISMISS_VELOCITY) {
          dismissSheet();
        } else {
          springBack();
        }
      },
      onPanResponderTerminate: () => {
        springBack();
      },
    })
  ).current;

  // Reset the drag position whenever the sheet is (re)opened.
  useEffect(() => {
    if (visible && !adjusting) {
      resetSheetPosition();
    }
  }, [visible, adjusting]);

  // Transient per-pin UI (manual-range stepper, in-flight report note) isn't
  // persisted — reset it whenever a different pin is shown. WaypointsScreen/
  // MapScreen keep this component mounted and just swap the `pin` prop, so
  // without this these would leak the previous pin's in-progress state.
  // (pendingReports itself is keyed by pinId, so it doesn't need resetting.)
  useEffect(() => {
    setManualDistanceM(null);
    setReportNote('');
  }, [pin?.id]);

  if (!pin) return null;

  const beginEditLabel = () => {
    setDraftLabel(pin.label);
    setEditingLabel(true);
  };

  const commitLabel = () => {
    const trimmed = draftLabel.trim();
    if (trimmed.length > 0) {
      onRename(trimmed);
    }
    setEditingLabel(false);
  };

  const confirmDelete = () => {
    Alert.alert('Delete waypoint?', `"${pin.label}" will be permanently removed.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: onDelete },
    ]);
  };

  const handleSendToCalTopo = async () => {
    try {
      await shareToCalTopo(pin);
    } catch (err) {
      Alert.alert('Could not share waypoint', 'Something went wrong preparing the CalTopo export. Please try again.');
    }
  };

  const handleCopyCoordinates = async () => {
    try {
      await copyCoordinates(pin);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (err) {
      Alert.alert('Could not copy coordinates', 'Please try again.');
    }
  };

  const handleViewInCalTopo = () => {
    Linking.openURL(calTopoViewUrl(pin)).catch(() => {
      Alert.alert('Could not open CalTopo', 'Please try again.');
    });
  };

  // --- Report inaccurate pin (two-step in-sheet wizard) ---------------------

  const beginReport = () => {
    // Step 1: snapshot the CURRENT position as `computed` (the position at
    // mark time / before this report's adjustment), then send the user to
    // Adjust mode to drag the pin to where the target really is.
    pendingReports.set(pin.id, { computedLat: pin.lat, computedLon: pin.lon });
    setReportNote('');
    onStartAdjust();
  };

  const cancelReport = () => {
    pendingReports.delete(pin.id);
    setReportNote('');
  };

  const finishReport = async () => {
    if (!pendingReport) return;
    setReportSubmitting(true);
    try {
      const report = buildPinReport(
        pin,
        pendingReport.computedLat,
        pendingReport.computedLon,
        pin.lat,
        pin.lon,
        reportNote.trim()
      );
      await writeDiagnostic(report);
      pendingReports.delete(pin.id);
      setReportNote('');
      Alert.alert('Report saved', 'Thanks — the diagnostic was saved on-device. Share it from Diagnostics on the Waypoints tab.');
    } catch (err) {
      Alert.alert('Could not save report', 'Something went wrong writing the diagnostic file. Please try again.');
    } finally {
      setReportSubmitting(false);
    }
  };

  // --- Manual range mode ------------------------------------------------

  const hasOrigin = pin.originLat != null && pin.originLon != null && pin.headingUsed != null;
  const currentDistanceM = manualDistanceM ?? pin.distanceM ?? MIN_MANUAL_DISTANCE_M;

  const applyManualDistance = (nextDistanceM: number) => {
    if (!hasOrigin) return;
    const clamped = Math.min(MAX_MANUAL_DISTANCE_M, Math.max(MIN_MANUAL_DISTANCE_M, nextDistanceM));
    setManualDistanceM(clamped);
    const dest = destinationPoint(pin.originLat as number, pin.originLon as number, pin.headingUsed as number, clamped);
    onMovePin(dest.lat, dest.lon, clamped);
  };

  const stepManualDistance = (deltaM: number) => {
    applyManualDistance(currentDistanceM + deltaM);
  };

  // Adjust-position mode: modal collapses to a slim banner so the map + draggable
  // marker are visible and usable underneath.
  if (adjusting) {
    const reportInProgress = pendingReport !== null;
    return (
      <Modal visible={visible} transparent animationType="fade">
        <View style={styles.adjustBannerWrap} pointerEvents="box-none">
          <View style={styles.adjustBanner}>
            <Text style={styles.adjustBannerText}>
              {reportInProgress
                ? 'Drag the pin to where the target REALLY is'
                : 'Drag the pin to adjust its position'}
            </Text>
            <Pressable style={styles.adjustDoneButton} onPress={onStopAdjust}>
              <Text style={styles.adjustDoneButtonText}>Done</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    );
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <Pressable style={styles.backdrop} onPress={dismissSheet} />
        <Animated.View style={[styles.sheet, { transform: [{ translateY }] }]}>
          <View style={styles.dragZone} {...panResponder.panHandlers}>
            <View style={styles.handle} />
          </View>
          <ScrollView showsVerticalScrollIndicator={false}>
            {pin.photoUri ? (
              <Image source={{ uri: pin.photoUri }} style={styles.photo} resizeMode="cover" />
            ) : null}

            {editingLabel ? (
              <TextInput
                value={draftLabel}
                onChangeText={setDraftLabel}
                onSubmitEditing={commitLabel}
                onBlur={commitLabel}
                autoFocus
                style={styles.labelInput}
                selectionColor="#E8C266"
                returnKeyType="done"
              />
            ) : (
              <Pressable onPress={beginEditLabel}>
                <Text style={styles.label}>{pin.label}</Text>
              </Pressable>
            )}

            <View style={styles.infoGrid}>
              <InfoRow label="Coordinates" value={`${formatCoord(pin.lat)}, ${formatCoord(pin.lon)}`} />
              <InfoRow
                label="Elevation"
                value={pin.elevationM != null ? `${pin.elevationM.toFixed(0)} m` : '—'}
              />
              <InfoRow
                label="Distance (at marking)"
                value={pin.distanceM != null ? `${pin.distanceM.toFixed(0)} m` : '—'}
              />
              <InfoRow
                label="Heading used"
                value={
                  pin.headingUsed != null
                    ? `${pin.headingUsed.toFixed(0)}° ${cardinalFor(pin.headingUsed)}`
                    : '—'
                }
              />
              <InfoRow
                label="Pitch used"
                value={pin.pitchUsed != null ? `${pin.pitchUsed.toFixed(1)}°` : '—'}
              />
              <InfoRow label="Created" value={formatDate(pin.createdAt)} />
              {pin.confidence != null ? (
                <InfoRow label="Confidence" value={capitalize(pin.confidence)} />
              ) : null}
            </View>

            <Text style={styles.sectionTitle}>Color</Text>
            <View style={styles.swatchRow}>
              {PIN_COLORS.map((color) => (
                <Pressable
                  key={color}
                  onPress={() => onColorChange(color)}
                  style={[
                    styles.swatch,
                    { backgroundColor: color },
                    pin.color === color && styles.swatchSelected,
                  ]}
                />
              ))}
            </View>

            {hasOrigin ? (
              <>
                <Text style={styles.sectionTitle}>Manual range</Text>
                <Pressable
                  style={styles.exportButton}
                  onPress={() => setManualDistanceM(currentDistanceM)}
                >
                  <Text style={styles.exportButtonText}>Set distance manually</Text>
                </Pressable>
                {manualDistanceM != null ? (
                  <View style={styles.stepperWrap}>
                    <Text style={styles.stepperDistance}>{formatDistance(currentDistanceM)}</Text>
                    <View style={styles.stepperRow}>
                      {DISTANCE_STEPS_M.map((delta) => (
                        <Pressable
                          key={delta}
                          style={styles.stepperButton}
                          onPress={() => stepManualDistance(delta)}
                        >
                          <Text style={styles.stepperButtonText}>
                            {delta > 0 ? `+${formatDistance(delta)}` : `−${formatDistance(-delta)}`}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                    <Text style={styles.exportCaption}>
                      Recomputes the pin along its original bearing at the chosen distance
                      (clamped {formatDistance(MIN_MANUAL_DISTANCE_M)}–{formatDistance(MAX_MANUAL_DISTANCE_M)}).
                    </Text>
                  </View>
                ) : null}
              </>
            ) : null}

            <Text style={styles.sectionTitle}>Export</Text>

            <Pressable style={styles.exportButton} onPress={handleSendToCalTopo}>
              <Text style={styles.exportButtonText}>Send to CalTopo</Text>
            </Pressable>
            <Text style={styles.exportCaption}>
              Opens the share sheet — choose CalTopo, or save to Files and use CalTopo's Import.
            </Text>

            <Pressable style={styles.exportButton} onPress={handleCopyCoordinates}>
              <Text style={styles.exportButtonText}>{copied ? 'Copied' : 'Copy coordinates'}</Text>
            </Pressable>

            <Pressable style={styles.exportButton} onPress={handleViewInCalTopo}>
              <Text style={styles.exportButtonText}>View area in CalTopo</Text>
            </Pressable>
            <Text style={styles.exportCaption}>
              Opens the location in CalTopo but doesn't add the pin (CalTopo limitation).
            </Text>

            <Text style={styles.sectionTitle}>Feedback</Text>

            {pendingReport ? (
              <>
                <Text style={styles.exportCaption}>
                  Step 2 of 2 — the pin is now at the corrected position. Add an optional note, then
                  finish the report.
                </Text>
                <TextInput
                  value={reportNote}
                  onChangeText={setReportNote}
                  placeholder="What was wrong? (optional)"
                  placeholderTextColor="#777"
                  style={styles.reportInput}
                  multiline
                />
                <Pressable
                  style={styles.exportButton}
                  onPress={finishReport}
                  disabled={reportSubmitting}
                >
                  <Text style={styles.exportButtonText}>
                    {reportSubmitting ? 'Saving…' : 'Finish report'}
                  </Text>
                </Pressable>
                <Pressable style={styles.closeButton} onPress={cancelReport}>
                  <Text style={styles.closeButtonText}>Cancel report</Text>
                </Pressable>
              </>
            ) : (
              <>
                <Text style={styles.exportCaption}>
                  First drag the pin to where the target REALLY is (Adjust position), then report.
                  This saves a local diagnostic file comparing the computed vs. corrected position —
                  it never leaves the device except by explicit share.
                </Text>
                <Pressable style={styles.exportButton} onPress={beginReport}>
                  <Text style={styles.exportButtonText}>Report inaccurate pin</Text>
                </Pressable>
              </>
            )}

            <Pressable style={styles.adjustButton} onPress={onStartAdjust}>
              <Text style={styles.adjustButtonText}>Adjust position</Text>
            </Pressable>

            <Pressable style={styles.deleteButton} onPress={confirmDelete}>
              <Text style={styles.deleteButtonText}>Delete waypoint</Text>
            </Pressable>

            <Pressable style={styles.closeButton} onPress={onClose}>
              <Text style={styles.closeButtonText}>Close</Text>
            </Pressable>
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}

const CARDINALS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
function cardinalFor(deg: number): string {
  return CARDINALS[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16];
}

function capitalize(s: string): string {
  return s.length > 0 ? s[0].toUpperCase() + s.slice(1) : s;
}

/** Formats a meter distance as "1.2 km" above 1000m, otherwise "###m". */
function formatDistance(distanceM: number): string {
  if (distanceM >= 1000) {
    return `${(distanceM / 1000).toFixed(distanceM % 1000 === 0 ? 0 : 1)} km`;
  }
  return `${distanceM.toFixed(0)} m`;
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.infoRow}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={styles.infoValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  sheet: {
    backgroundColor: '#1a1a1a',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: '#3a3226',
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 32,
    maxHeight: '85%',
  },
  dragZone: {
    paddingTop: 6,
    paddingBottom: 14,
    marginBottom: -14,
  },
  handle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#444',
  },
  photo: {
    width: '100%',
    height: 180,
    borderRadius: 12,
    marginBottom: 16,
    backgroundColor: '#000',
  },
  label: {
    fontSize: 22,
    fontWeight: '700',
    color: '#E8C266',
    marginBottom: 4,
  },
  labelInput: {
    fontSize: 22,
    fontWeight: '700',
    color: '#E8C266',
    borderBottomWidth: 1,
    borderBottomColor: '#E8C266',
    paddingVertical: 2,
    marginBottom: 4,
  },
  infoGrid: {
    marginTop: 12,
    marginBottom: 8,
  },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#333',
  },
  infoLabel: {
    fontSize: 13,
    color: '#999',
  },
  infoValue: {
    fontSize: 13,
    color: '#eee',
    fontWeight: '500',
  },
  sectionTitle: {
    fontSize: 13,
    color: '#999',
    marginTop: 16,
    marginBottom: 8,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  swatchRow: {
    flexDirection: 'row',
    gap: 12,
  },
  swatch: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 2,
    borderColor: 'transparent',
  },
  swatchSelected: {
    borderColor: '#fff',
  },
  exportButton: {
    marginTop: 8,
    paddingVertical: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E8C266',
    alignItems: 'center',
  },
  exportButtonText: {
    color: '#E8C266',
    fontWeight: '600',
    fontSize: 15,
  },
  exportCaption: {
    color: '#999',
    fontSize: 12,
    marginTop: 6,
    marginBottom: 4,
    lineHeight: 16,
  },
  adjustButton: {
    marginTop: 24,
    paddingVertical: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E8C266',
    alignItems: 'center',
  },
  adjustButtonText: {
    color: '#E8C266',
    fontWeight: '600',
    fontSize: 15,
  },
  deleteButton: {
    marginTop: 12,
    paddingVertical: 12,
    borderRadius: 10,
    backgroundColor: '#3a1f1f',
    alignItems: 'center',
  },
  deleteButtonText: {
    color: '#e06c6c',
    fontWeight: '600',
    fontSize: 15,
  },
  closeButton: {
    marginTop: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  closeButtonText: {
    color: '#999',
    fontSize: 14,
  },
  adjustBannerWrap: {
    flex: 1,
    justifyContent: 'flex-start',
    alignItems: 'center',
    paddingTop: 60,
  },
  adjustBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#1a1a1acc',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E8C266',
    paddingVertical: 10,
    paddingHorizontal: 16,
    gap: 12,
  },
  adjustBannerText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '500',
  },
  adjustDoneButton: {
    backgroundColor: '#E8C266',
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 14,
  },
  adjustDoneButtonText: {
    color: '#1a1a1a',
    fontWeight: '700',
    fontSize: 13,
  },
  stepperWrap: {
    marginTop: 10,
    marginBottom: 4,
  },
  stepperDistance: {
    color: '#E8C266',
    fontSize: 20,
    fontWeight: '700',
    textAlign: 'center',
    marginBottom: 10,
  },
  stepperRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    justifyContent: 'center',
  },
  stepperButton: {
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#3a3226',
    backgroundColor: '#232323',
    minWidth: 56,
    alignItems: 'center',
  },
  stepperButtonText: {
    color: '#eee',
    fontWeight: '600',
    fontSize: 13,
  },
  reportInput: {
    marginTop: 8,
    marginBottom: 4,
    borderWidth: 1,
    borderColor: '#3a3226',
    borderRadius: 10,
    padding: 10,
    color: '#eee',
    fontSize: 14,
    minHeight: 60,
    textAlignVertical: 'top',
  },
});
