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

const PIN_COLORS = ['#E8C266', '#7FB3D5', '#8FBF6F', '#D97D6C', '#B98FD1', '#5FBFB3'];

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
}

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
}: PinDetailScreenProps) {
  const [editingLabel, setEditingLabel] = useState(false);
  const [draftLabel, setDraftLabel] = useState('');
  const [copied, setCopied] = useState(false);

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

  // Adjust-position mode: modal collapses to a slim banner so the map + draggable
  // marker are visible and usable underneath.
  if (adjusting) {
    return (
      <Modal visible={visible} transparent animationType="fade">
        <View style={styles.adjustBannerWrap} pointerEvents="box-none">
          <View style={styles.adjustBanner}>
            <Text style={styles.adjustBannerText}>Drag the pin to adjust its position</Text>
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
});
