import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  updateDoc,
  where,
} from 'firebase/firestore';
import { Boxes, LogOut, PackageCheck, ShoppingBag, Store, Wallet } from 'lucide-react-native';
import { auth, db } from './src/config/firebase';
import { LoginScreen } from './src/screens/LoginScreen';
import {
  setupShopNotifications,
  triggerLoudShopOrderAlert,
} from './src/services/notificationService';
import {
  acceptSubOrderTx,
  formatRs,
  rejectSubOrderTx,
  toggleShopAcceptingOrders,
  updateSubOrderPrepTx,
  verifyShopPickupOtpTx,
} from './src/services/shopAppService';
import { Shop, ShopAccountMapping, ShopLedgerEntry, SubOrder } from './src/types/shop';

type TabKey = 'orders' | 'inventory' | 'earnings' | 'account';

export default function App() {
  const [booting, setBooting] = useState(true);
  const [account, setAccount] = useState<ShopAccountMapping | null>(null);
  const [shop, setShop] = useState<Shop | null>(null);
  const [activeTab, setActiveTab] = useState<TabKey>('orders');
  const [tabHistory, setTabHistory] = useState<TabKey[]>([]);

  const [subOrders, setSubOrders] = useState<SubOrder[]>([]);
  const [orderFilter, setOrderFilter] = useState<'new' | 'preparing' | 'ready' | 'completed'>('new');
  const [ledger, setLedger] = useState<ShopLedgerEntry[]>([]);
  const [otpInputs, setOtpInputs] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const alertedOrderIds = useRef<Set<string>>(new Set());

  const navigateTab = (next: TabKey) => {
    setActiveTab((cur) => {
      if (cur !== next) setTabHistory((h) => [...h, cur]);
      return next;
    });
  };

  const handleBackRef = useRef<() => boolean>(() => false);
  handleBackRef.current = () => {
    if (!account || !shop) return false;
    if (tabHistory.length > 0) {
      const prev = tabHistory[tabHistory.length - 1];
      setTabHistory((h) => h.slice(0, -1));
      setActiveTab(prev);
      return true;
    }
    if (activeTab !== 'orders') {
      setActiveTab('orders');
      return true;
    }
    Alert.alert('Exit Gozi Partner', 'Close Gozi Partner Shop App?', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Exit', style: 'destructive', onPress: () => BackHandler.exitApp() },
    ]);
    return true;
  };

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => handleBackRef.current());
    return () => sub.remove();
  }, []);

  useEffect(() => {
    let unsubAcc: (() => void) | undefined;
    const unsubAuth = onAuthStateChanged(auth, (user) => {
      if (!user) {
        setAccount(null);
        setShop(null);
        setBooting(false);
        return;
      }
      unsubAcc = onSnapshot(doc(db, 'shopAccounts', user.uid), (snap) => {
        if (!snap.exists()) {
          setAccount(null);
          setShop(null);
          setBooting(false);
          return;
        }
        const acc = snap.data() as ShopAccountMapping;
        if (!acc.isActive) {
          setAccount(null);
          setShop(null);
          setBooting(false);
          return;
        }
        setAccount(acc);
        setBooting(false);
      });
    });
    return () => {
      unsubAuth();
      unsubAcc?.();
    };
  }, []);

  useEffect(() => {
    if (!account?.shopId) return;
    const shopId = account.shopId;

    setupShopNotifications().then((token) => {
      if (token) {
        updateDoc(doc(db, 'shops', shopId), { expoPushToken: token }).catch(() => {});
      }
    });

    const unsubShop = onSnapshot(doc(db, 'shops', shopId), (snap) => {
      if (snap.exists()) setShop({ id: snap.id, ...(snap.data() as Omit<Shop, 'id'>) });
    });

    const unsubOrders = onSnapshot(
      query(collection(db, 'subOrders'), where('shopId', '==', shopId)),
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<SubOrder, 'id'>) }))
          .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
          .slice(0, 50);
        setSubOrders(list);

        for (const o of list) {
          if (o.status === 'PENDING_ACCEPTANCE' && !alertedOrderIds.current.has(o.id)) {
            alertedOrderIds.current.add(o.id);
            triggerLoudShopOrderAlert(o.subOrderNumber, o.items.length);
            setActiveTab('orders');
            break;
          }
        }
      },
      (err) => console.warn('Shop subOrders listener error:', err)
    );

    const unsubLedger = onSnapshot(
      query(collection(db, 'shopLedger'), where('shopId', '==', shopId)),
      (snap) =>
        setLedger(
          snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<ShopLedgerEntry, 'id'>) }))
            .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
            .slice(0, 40)
        ),
      (err) => console.warn('Shop ledger listener error:', err)
    );

    return () => {
      unsubShop();
      unsubOrders();
      unsubLedger();
    };
  }, [account?.shopId]);

  if (booting) {
    return (
      <View style={styles.boot}>
        <ActivityIndicator size="large" color="#0F766E" />
      </View>
    );
  }

  if (!account || !shop) {
    return (
      <SafeAreaProvider>
        <StatusBar style="light" />
        <LoginScreen
          onAuthenticated={(s, acc) => {
            setShop(s);
            setAccount(acc);
          }}
        />
      </SafeAreaProvider>
    );
  }

  const newOrders = subOrders.filter((o) => o.status === 'PENDING_ACCEPTANCE');
  const preparingOrders = subOrders.filter((o) =>
    ['ACCEPTED', 'PREPARING'].includes(o.status)
  );
  const readyOrders = subOrders.filter((o) =>
    ['PACKED', 'ASSIGNED_TO_RIDER', 'PICKED_UP'].includes(o.status)
  );
  const completedOrders = subOrders.filter((o) => o.status === 'DELIVERED');
  const displayedOrders =
    orderFilter === 'new'
      ? newOrders
      : orderFilter === 'preparing'
        ? preparingOrders
        : orderFilter === 'ready'
          ? readyOrders
          : completedOrders;
  const stockEntries = Object.entries(shop.shopStock || {});

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <StatusBar style="dark" />

        {/* Header */}
        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <Text style={styles.headerTitle}>{shop.name}</Text>
            <Text style={styles.headerSub}>
              {shop.isAcceptingOrders ? 'Accepting Orders' : 'Paused'} • {newOrders.length} New
            </Text>
          </View>
          <Switch
            value={shop.isAcceptingOrders}
            onValueChange={(val) => toggleShopAcceptingOrders(shop.id, val)}
            trackColor={{ false: '#CBD5E1', true: '#0F766E' }}
          />
        </View>

        <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
          {activeTab === 'orders' && (
            <>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 12 }}>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  {(
                    [
                      { key: 'new', label: `New Orders (${newOrders.length})` },
                      { key: 'preparing', label: `Preparing (${preparingOrders.length})` },
                      { key: 'ready', label: `Ready for Pickup (${readyOrders.length})` },
                      { key: 'completed', label: `Completed (${completedOrders.length})` },
                    ] as const
                  ).map((pill) => {
                    const active = orderFilter === pill.key;
                    return (
                      <TouchableOpacity
                        key={pill.key}
                        onPress={() => setOrderFilter(pill.key)}
                        style={{
                          paddingHorizontal: 12,
                          paddingVertical: 8,
                          borderRadius: 999,
                          backgroundColor: active ? '#0F766E' : '#FFFFFF',
                          borderWidth: 1,
                          borderColor: active ? '#0F766E' : '#E2E8F0',
                        }}
                      >
                        <Text style={{ fontSize: 12, fontWeight: '800', color: active ? '#FFFFFF' : '#334155' }}>
                          {pill.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </ScrollView>

              {displayedOrders.length === 0 ? (
                <View style={styles.emptyCard}>
                  <PackageCheck size={36} color="#0F766E" />
                  <Text style={styles.emptyTitle}>No Orders in This Section</Text>
                  <Text style={styles.emptySub}>
                    Keep notifications allowed—you will hear a loud alert whenever Admin dispatches a new order.
                  </Text>
                </View>
              ) : null}

              {displayedOrders.map((o) => (
                <View
                  key={o.id}
                  style={[styles.orderCard, o.status === 'PENDING_ACCEPTANCE' && styles.orderCardUrgent]}
                >
                  <View style={styles.orderTop}>
                    <Text style={styles.orderNum}>#{o.subOrderNumber}</Text>
                    <Text style={styles.orderBadge}>{o.status.replace(/_/g, ' ')}</Text>
                  </View>
                  <Text style={styles.orderMeta}>
                    Customer: {o.customerName} • Payout: {formatRs(o.shopEarnings)}
                  </Text>
                  {o.riderName ? (
                    <Text style={styles.riderTag}>
                      Rider: {o.riderName} ({o.riderPhone || 'Assigned'})
                    </Text>
                  ) : null}

                  <View style={styles.itemsBox}>
                    {o.items.map((it, idx) => (
                      <Text key={idx} style={styles.itemLine}>
                        • {it.qty}x {it.name} ({it.unit}) — {formatRs(it.subtotal)}
                      </Text>
                    ))}
                  </View>

                  {o.status === 'PENDING_ACCEPTANCE' && (
                    <View style={styles.btnRow}>
                      <TouchableOpacity
                        style={styles.rejectBtn}
                        disabled={busyId === o.id}
                        onPress={() => {
                          setBusyId(o.id);
                          rejectSubOrderTx(o.id, 'Out of stock').finally(() => setBusyId(null));
                        }}
                      >
                        <Text style={styles.rejectText}>Reject</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={styles.acceptBtn}
                        disabled={busyId === o.id}
                        onPress={async () => {
                          setBusyId(o.id);
                          try {
                            await acceptSubOrderTx(o.id, account.uid);
                          } catch (err: any) {
                            Alert.alert('Error', err?.message || 'Accept failed.');
                          } finally {
                            setBusyId(null);
                          }
                        }}
                      >
                        <Text style={styles.acceptText}>Accept Order</Text>
                      </TouchableOpacity>
                    </View>
                  )}

                  {o.status === 'ACCEPTED' && (
                    <TouchableOpacity
                      style={styles.primaryAction}
                      disabled={busyId === o.id}
                      onPress={() => {
                        setBusyId(o.id);
                        updateSubOrderPrepTx(o.id, 'PREPARING').finally(() => setBusyId(null));
                      }}
                    >
                      <Text style={styles.primaryActionText}>Start Preparing</Text>
                    </TouchableOpacity>
                  )}

                  {o.status === 'PREPARING' && (
                    <TouchableOpacity
                      style={[styles.primaryAction, { backgroundColor: '#7C3AED' }]}
                      disabled={busyId === o.id}
                      onPress={() => {
                        setBusyId(o.id);
                        updateSubOrderPrepTx(o.id, 'PACKED').finally(() => setBusyId(null));
                      }}
                    >
                      <Text style={styles.primaryActionText}>Mark Packed & Ready</Text>
                    </TouchableOpacity>
                  )}

                  {(o.status === 'PACKED' || o.status === 'ASSIGNED_TO_RIDER') && (
                    <View style={styles.otpRow}>
                      <TextInput
                        style={styles.otpInput}
                        placeholder="Rider Pickup OTP"
                        keyboardType="number-pad"
                        maxLength={6}
                        value={otpInputs[o.id] || ''}
                        onChangeText={(txt) => setOtpInputs((p) => ({ ...p, [o.id]: txt }))}
                      />
                      <TouchableOpacity
                        style={styles.otpBtn}
                        disabled={busyId === o.id}
                        onPress={async () => {
                          setBusyId(o.id);
                          try {
                            await verifyShopPickupOtpTx(o.id, otpInputs[o.id] || '');
                            Alert.alert('Handover Confirmed', 'Rider pickup verified!');
                          } catch (err: any) {
                            Alert.alert('OTP Error', err?.message || 'Verification failed.');
                          } finally {
                            setBusyId(null);
                          }
                        }}
                      >
                        <Text style={styles.otpBtnText}>Verify Handover</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </View>
              ))}
            </>
          )}

          {activeTab === 'inventory' && (
            <View style={styles.card}>
              <Text style={styles.sectionTitle}>Shop Stock Quick Toggle ({stockEntries.length})</Text>
              {stockEntries.length === 0 ? (
                <Text style={styles.emptySub}>No shop stock entries configured yet.</Text>
              ) : (
                stockEntries.map(([pid, entry]) => (
                  <View key={pid} style={styles.stockRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.stockId}>{pid}</Text>
                      <Text style={styles.stockMeta}>
                        Physical: {entry.stockCount} • Reserved: {entry.reservedCount || 0}
                      </Text>
                    </View>
                    <Switch
                      value={entry.inStock !== false}
                      onValueChange={(val) => {
                        const next = { ...(shop.shopStock || {}) };
                        next[pid] = { ...entry, inStock: val, updatedAt: new Date().toISOString() };
                        updateDoc(doc(db, 'shops', shop.id), { shopStock: next });
                      }}
                    />
                  </View>
                ))
              )}
            </View>
          )}

          {activeTab === 'earnings' && (
            <>
              <View style={styles.earnHero}>
                <Text style={styles.earnTag}>PENDING SHOP PAYOUT</Text>
                <Text style={styles.earnVal}>{formatRs(shop.pendingPayout)}</Text>
                <Text style={styles.earnSub}>
                  Gross Sales: {formatRs(shop.grossSales)} • Paid Out: {formatRs(shop.totalPaidOut)} •{' '}
                  {completedOrders.length} Delivered
                </Text>
              </View>
              {ledger.map((l) => (
                <View key={l.id} style={styles.ledgerRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.stockId}>
                      #{l.subOrderNumber} • {l.type.replace(/_/g, ' ')}
                    </Text>
                    <Text style={styles.stockMeta}>
                      {l.deliveredDate} • Gross {formatRs(l.grossSales)}
                    </Text>
                  </View>
                  <Text style={styles.ledgerAmt}>{formatRs(l.netEarnings)}</Text>
                </View>
              ))}
            </>
          )}

          {activeTab === 'account' && (
            <View style={styles.card}>
              <Text style={styles.sectionTitle}>{shop.name}</Text>
              <Text style={styles.stockMeta}>{shop.address}</Text>
              <Text style={styles.stockMeta}>Phone: {shop.phone}</Text>
              <Text style={styles.stockMeta}>Platform Fee: {shop.platformFeePercent}%</Text>
              <TouchableOpacity style={styles.logoutBtn} onPress={() => signOut(auth)}>
                <LogOut size={18} color="#DC2626" />
                <Text style={styles.logoutText}>Sign Out</Text>
              </TouchableOpacity>
            </View>
          )}
        </ScrollView>

        <View style={styles.tabBar}>
          {(
            [
              { key: 'orders', label: 'Orders', Icon: ShoppingBag, badge: newOrders.length },
              { key: 'inventory', label: 'Stock', Icon: Boxes },
              { key: 'earnings', label: 'Earnings', Icon: Wallet },
              { key: 'account', label: 'Shop', Icon: Store },
            ] as const
          ).map(({ key, label, Icon, ...rest }) => {
            const active = activeTab === key;
            const badge = 'badge' in rest ? rest.badge : 0;
            return (
              <TouchableOpacity key={key} style={styles.tabBtn} onPress={() => navigateTab(key)}>
                <View style={{ position: 'relative' }}>
                  <Icon size={21} color={active ? '#0F766E' : '#64748B'} />
                  {badge > 0 ? <View style={styles.tabDot} /> : null}
                </View>
                <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>{label}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  boot: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  safe: { flex: 1, backgroundColor: '#F1F5F9' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  headerTitle: { fontSize: 17, fontWeight: '900', color: '#0F172A' },
  headerSub: { fontSize: 12, fontWeight: '700', color: '#0F766E' },
  body: { flex: 1 },
  bodyContent: { padding: 16, gap: 12, paddingBottom: 32 },
  emptyCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 28,
    alignItems: 'center',
    gap: 8,
  },
  emptyTitle: { fontSize: 16, fontWeight: '800', color: '#0F172A' },
  emptySub: { fontSize: 13, color: '#64748B', textAlign: 'center' },
  orderCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 15,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 8,
  },
  orderCardUrgent: { borderColor: '#EA580C', borderWidth: 2, backgroundColor: '#FFF7ED' },
  orderTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  orderNum: { fontSize: 16, fontWeight: '900', color: '#0F172A' },
  orderBadge: { fontSize: 11, fontWeight: '900', color: '#0F766E' },
  orderMeta: { fontSize: 12, fontWeight: '700', color: '#475569' },
  riderTag: { fontSize: 12, fontWeight: '800', color: '#0284C7' },
  itemsBox: { backgroundColor: '#F8FAFC', borderRadius: 12, padding: 10, gap: 3 },
  itemLine: { fontSize: 13, fontWeight: '600', color: '#0F172A' },
  btnRow: { flexDirection: 'row', gap: 10, marginTop: 4 },
  rejectBtn: {
    flex: 1,
    height: 46,
    borderRadius: 12,
    backgroundColor: '#FEE2E2',
    justifyContent: 'center',
    alignItems: 'center',
  },
  rejectText: { color: '#B91C1C', fontWeight: '800' },
  acceptBtn: {
    flex: 2,
    height: 46,
    borderRadius: 12,
    backgroundColor: '#059669',
    justifyContent: 'center',
    alignItems: 'center',
  },
  acceptText: { color: '#FFFFFF', fontWeight: '900', fontSize: 15 },
  primaryAction: {
    height: 46,
    borderRadius: 12,
    backgroundColor: '#0284C7',
    justifyContent: 'center',
    alignItems: 'center',
  },
  primaryActionText: { color: '#FFFFFF', fontWeight: '800' },
  otpRow: { flexDirection: 'row', gap: 8, marginTop: 4 },
  otpInput: {
    flex: 1,
    height: 44,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 12,
    paddingHorizontal: 12,
    backgroundColor: '#F8FAFC',
    fontWeight: '800',
  },
  otpBtn: {
    backgroundColor: '#059669',
    paddingHorizontal: 14,
    borderRadius: 12,
    justifyContent: 'center',
  },
  otpBtnText: { color: '#FFFFFF', fontWeight: '800', fontSize: 12 },
  card: { backgroundColor: '#FFFFFF', borderRadius: 18, padding: 16, gap: 10 },
  sectionTitle: { fontSize: 16, fontWeight: '800', color: '#0F172A' },
  stockRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  stockId: { fontSize: 13, fontWeight: '800', color: '#0F172A' },
  stockMeta: { fontSize: 12, color: '#64748B' },
  earnHero: { backgroundColor: '#0F766E', borderRadius: 18, padding: 18, gap: 4 },
  earnTag: { color: '#CCFBF1', fontSize: 11, fontWeight: '900' },
  earnVal: { color: '#FFFFFF', fontSize: 28, fontWeight: '900' },
  earnSub: { color: '#E2E8F0', fontSize: 12, fontWeight: '600' },
  ledgerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    padding: 13,
    borderRadius: 14,
  },
  ledgerAmt: { fontSize: 14, fontWeight: '900', color: '#059669' },
  logoutBtn: {
    marginTop: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#FEF2F2',
    height: 46,
    borderRadius: 12,
  },
  logoutText: { color: '#DC2626', fontWeight: '800' },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    paddingVertical: 8,
  },
  tabBtn: { flex: 1, alignItems: 'center', gap: 3 },
  tabLabel: { fontSize: 11, fontWeight: '700', color: '#64748B' },
  tabLabelActive: { color: '#0F766E', fontWeight: '900' },
  tabDot: {
    position: 'absolute',
    top: -2,
    right: -4,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#EA580C',
  },
});
