import { signInWithEmailAndPassword, signOut } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  updateDoc,
  where,
} from 'firebase/firestore';
import { auth, db } from '../config/firebase';
import { Shop, ShopAccountMapping, SubOrder } from '../types/shop';

function calculateDistanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  return R * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

export function toSafeNumber(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

export function formatRs(val: unknown): string {
  return `Rs. ${Math.round(toSafeNumber(val, 0)).toLocaleString('en-NP')}`;
}

export function buildShopAuthEmail(loginIdOrEmail: string): string {
  const clean = loginIdOrEmail.trim().toLowerCase();
  if (clean.includes('@')) return clean;
  return `${clean.replace(/[^a-z0-9._-]/g, '')}@shop.gozi.app`;
}

export async function signInShopPartner(loginIdOrEmail: string, password: string): Promise<{
  shop: Shop;
  account: ShopAccountMapping;
}> {
  const email = buildShopAuthEmail(loginIdOrEmail);
  let cred;
  try {
    cred = await signInWithEmailAndPassword(auth, email, password);
  } catch (err: any) {
    const code = err?.code || '';
    if (
      code === 'auth/invalid-credential' ||
      code === 'auth/wrong-password' ||
      code === 'auth/user-not-found'
    ) {
      throw new Error(`Invalid Shop ID/Email or password (${email}).`);
    }
    throw new Error(err?.message || 'Sign in failed.');
  }

  const accSnap = await getDoc(doc(db, 'shopAccounts', cred.user.uid));
  if (!accSnap.exists()) {
    await signOut(auth);
    throw new Error('This account is not linked to a Gozi Partner Shop.');
  }
  const account = accSnap.data() as ShopAccountMapping;
  if (!account.isActive) {
    await signOut(auth);
    throw new Error('This shop account has been suspended by Admin.');
  }

  const shopSnap = await getDoc(doc(db, 'shops', account.shopId));
  if (!shopSnap.exists()) {
    await signOut(auth);
    throw new Error('Shop profile not found.');
  }
  return {
    shop: { id: shopSnap.id, ...(shopSnap.data() as Omit<Shop, 'id'>) },
    account,
  };
}

export async function acceptSubOrderTx(subOrderId: string, actorUid: string): Promise<void> {
  const now = new Date().toISOString();
  let parentOrderId = '';
  let shopName = '';
  let subOrderNumber = '';

  await runTransaction(db, async (tx) => {
    const subRef = doc(db, 'subOrders', subOrderId);
    const subSnap = await tx.get(subRef);
    if (!subSnap.exists()) throw new Error('Sub-order not found.');
    const sub = subSnap.data() as SubOrder;
    if (sub.status !== 'PENDING_ACCEPTANCE') {
      throw new Error(`Order is already ${sub.status}.`);
    }

    const shopRef = doc(db, 'shops', sub.shopId);
    const shopSnap = await tx.get(shopRef);
    if (!shopSnap.exists()) throw new Error('Shop not found.');
    const shop = shopSnap.data() as Shop;

    parentOrderId = sub.parentOrderId;
    shopName = sub.shopName;
    subOrderNumber = sub.subOrderNumber;

    const nextStock = { ...(shop.shopStock || {}) };
    if (!sub.stockReserved) {
      for (const item of sub.items) {
        const entry = nextStock[item.productId] || { inStock: true, stockCount: 20, reservedCount: 0 };
        const total = toSafeNumber(entry.stockCount, 0);
        const reserved = toSafeNumber(entry.reservedCount, 0);
        const available = total - reserved;
        if (entry.inStock === false || available < item.qty) {
          throw new Error(`Insufficient stock for ${item.name} (Available: ${available}).`);
        }
        nextStock[item.productId] = {
          ...entry,
          reservedCount: reserved + item.qty,
          updatedAt: now,
        };
      }
      tx.update(shopRef, { shopStock: nextStock, updatedAt: now });
    }

    tx.update(subRef, {
      status: 'PACKED',
      stockReserved: true,
      acceptedAt: now,
      packedAt: now,
      updatedAt: now,
    });
  });

  if (parentOrderId) {
    const siblingsSnap = await getDocs(
      query(collection(db, 'subOrders'), where('parentOrderId', '==', parentOrderId))
    );
    const activeSubs = siblingsSnap.docs
      .map((d) => d.data() as SubOrder)
      .filter((s) => s.status !== 'REJECTED' && s.status !== 'CANCELLED' && s.status !== 'FAILED');
    const allAccepted = activeSubs.every((s) => s.status !== 'PENDING_ACCEPTANCE');

    await updateDoc(doc(db, 'orders', parentOrderId), {
      status: allAccepted ? 'all_shops_confirmed' : 'partially_accepted',
      fulfillmentStage: 'SHOP_ACCEPTED',
      acceptedAt: now,
      updatedAt: now,
    }).catch(() => {});

    if (allAccepted) {
      await autoAssignRiderOnAccept(parentOrderId).catch((err) =>
        console.warn('Auto rider dispatch skipped/queued:', err)
      );
    }
    void shopName;
    void subOrderNumber;
    void actorUid;
  }
}

async function autoAssignRiderOnAccept(parentOrderId: string): Promise<void> {
  const [ridersSnap, subsSnap] = await Promise.all([
    getDocs(collection(db, 'riders')),
    getDocs(query(collection(db, 'subOrders'), where('parentOrderId', '==', parentOrderId))),
  ]);

  const activeSubsPre = subsSnap.docs
    .map((d) => d.data() as SubOrder)
    .filter((s) => !['REJECTED', 'CANCELLED', 'FAILED'].includes(s.status));
  if (
    activeSubsPre.length === 0 ||
    activeSubsPre.some((s) => s.status === 'PENDING_ACCEPTANCE' || String(s.status) === 'AWAITING_ADMIN_CONTACT')
  ) {
    return;
  }

  const candidateIds = ridersSnap.docs
    .filter((d) => {
      const r = d.data();
      return r.isActive !== false && r.status === 'online' && !r.currentOrderId;
    })
    .map((d) => d.id);

  const now = new Date().toISOString();

  await runTransaction(db, async (tx) => {
    const parentRef = doc(db, 'orders', parentOrderId);
    const otpRef = doc(db, 'orderOtps', parentOrderId);
    const [parentSnap, cfgSnap, otpSnap] = await Promise.all([
      tx.get(parentRef),
      tx.get(doc(db, 'settings', 'riderConfig')),
      tx.get(otpRef),
    ]);
    if (!parentSnap.exists()) return;
    const parent = parentSnap.data() as any;
    if (parent.status === 'pending_admin_approval' || parent.riderId) return;

    const subIds: string[] = Array.isArray(parent.subOrderIds)
      ? Array.from(new Set(parent.subOrderIds.filter((id: any) => typeof id === 'string' && id)))
      : subsSnap.docs.map((d) => d.id);

    const [riderSnaps, subSnaps] = await Promise.all([
      Promise.all(candidateIds.map((rid) => tx.get(doc(db, 'riders', rid)))),
      Promise.all(subIds.map((sid) => tx.get(doc(db, 'subOrders', sid)))),
    ]);

    const activeSubs = subSnaps
      .filter((s) => s.exists())
      .map((s) => ({ id: s.id, ...(s.data() as any) }))
      .filter((s) => !['REJECTED', 'CANCELLED', 'FAILED'].includes(s.status));

    if (
      activeSubs.length === 0 ||
      activeSubs.some((s) => s.status === 'PENDING_ACCEPTANCE' || s.status === 'AWAITING_ADMIN_CONTACT')
    ) {
      return;
    }

    const anchorLat = toSafeNumber(activeSubs[0]?.shopLat ?? parent.deliveryAddress?.lat, 27.4287);
    const anchorLng = toSafeNumber(activeSubs[0]?.shopLng ?? parent.deliveryAddress?.lng, 85.0331);
    const dropLat = toSafeNumber(parent.deliveryAddress?.lat, 27.4287);
    const dropLng = toSafeNumber(parent.deliveryAddress?.lng, 85.0331);
    const distanceKm = Math.max(0.5, Number(calculateDistanceKm(anchorLat, anchorLng, dropLat, dropLng).toFixed(2)));
    const excludedSet = new Set<string>(Array.isArray(parent.excludedRiderIds) ? parent.excludedRiderIds : []);

    const freeRiders = riderSnaps
      .filter((r) => r.exists())
      .map((r) => ({ id: r.id, ...(r.data() as any) }))
      .filter((r) => {
        if (excludedSet.has(r.id) || r.isActive === false || r.status !== 'online' || r.currentOrderId) {
          return false;
        }
        if ((r.vehicleType || 'BIKE') === 'CYCLE') {
          return distanceKm <= toSafeNumber(r.maxDeliveryDistanceKm, 2.0);
        }
        return true;
      })
      .sort((a, b) => {
        const dA = calculateDistanceKm(anchorLat, anchorLng, a.lat ?? 27.4212, a.lng ?? 85.0427);
        const dB = calculateDistanceKm(anchorLat, anchorLng, b.lat ?? 27.4212, b.lng ?? 85.0427);
        return dA - dB;
      });

    const chosen = freeRiders[0];
    if (!chosen) {
      tx.update(parentRef, {
        status: 'waiting_for_rider',
        fulfillmentStage: 'WAITING_FOR_RIDER',
        updatedAt: now,
      });
      return;
    }

    const otpDoc = otpSnap.exists() ? (otpSnap.data() as any) : {};
    const sharedPickupOtp =
      String(otpDoc.pickupOtp || parent.parentPickupOtp || activeSubs[0]?.pickupOtp || '').trim() ||
      String(Math.floor(100000 + Math.random() * 900000));
    const pickupOtps: Record<string, { otp: string; verified: boolean }> = {};
    for (const s of activeSubs) {
      pickupOtps[s.shopId] = { otp: sharedPickupOtp, verified: Boolean(s.pickupOtpVerified) };
    }

    const rCfg = cfgSnap.exists() ? (cfgSnap.data() as any) : {};
    const ftTarget = toSafeNumber(chosen.dailyDeliveryTarget, 12);
    const isFtBelow = (chosen.riderType || 'PART_TIME') === 'FULL_TIME' && toSafeNumber(chosen.todayDeliveries, 0) < ftTarget;
    const estEarning = isFtBelow ? 0 : Math.max(toSafeNumber(rCfg.payoutFullTimeMinRs, 20), Math.min(toSafeNumber(rCfg.payoutPartTimeMaxRs, 50), 25 + Math.round(distanceKm * 4)));

    const assignRef = doc(collection(db, 'riderAssignments'));
    tx.set(assignRef, {
      id: assignRef.id,
      orderId: parentOrderId,
      orderNumber: parent.orderNumber || parentOrderId,
      riderId: chosen.id,
      riderName: chosen.name,
      riderPhone: chosen.phone,
      riderType: chosen.riderType || 'PART_TIME',
      vehicleType: chosen.vehicleType || 'BIKE',
      zone: chosen.zone || 'Hetauda Central',
      shopNames: activeSubs.map((s) => s.shopName),
      pickupStops: activeSubs.map((s) => ({
        shopId: s.shopId,
        shopName: s.shopName,
        shopPhone: s.shopPhone || '',
        shopAddress: s.shopAddress || 'Hetauda',
        lat: toSafeNumber(s.shopLat, 27.4287),
        lng: toSafeNumber(s.shopLng, 85.0331),
        subOrderId: s.id,
        subOrderNumber: s.subOrderNumber,
        status: s.status,
      })),
      parentPickupOtp: sharedPickupOtp,
      pickupOtps,
      customerName: parent.customerName || 'Customer',
      customerPhone: parent.customerPhone || '',
      customerAddress: parent.deliveryAddress?.fullAddress || 'Hetauda',
      dropoffLat: dropLat,
      dropoffLng: dropLng,
      distanceKm,
      riderEstimatedEarning: estEarning,
      paymentMethod: String(parent.paymentMethod || 'cod').toLowerCase() === 'online' ? 'online' : 'cod',
      codAmountToCollect: String(parent.paymentMethod || 'cod').toLowerCase() === 'cod' ? toSafeNumber(parent.bill?.grandTotal ?? parent.total, 0) : 0,
      status: 'ASSIGNED',
      attemptNumber: 1,
      assignedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    tx.set(otpRef, { orderId: parentOrderId, pickupOtp: sharedPickupOtp, assignedRiderId: chosen.id, updatedAt: now }, { merge: true });
    tx.update(doc(db, 'riders', chosen.id), {
      status: 'busy',
      currentOrderId: parentOrderId,
      currentAssignmentId: assignRef.id,
      updatedAt: now,
    });
    tx.update(parentRef, {
      status: 'rider_assigned',
      fulfillmentStage: 'RIDER_ASSIGNED',
      riderId: chosen.id,
      riderName: chosen.name,
      riderPhone: chosen.phone,
      updatedAt: now,
    });
    for (const s of activeSubs) {
      tx.update(doc(db, 'subOrders', s.id), {
        status: 'ASSIGNED_TO_RIDER',
        riderId: chosen.id,
        riderName: chosen.name,
        riderPhone: chosen.phone,
        updatedAt: now,
      });
    }
  });
}

export async function rejectSubOrderTx(subOrderId: string, reason: string): Promise<void> {
  const now = new Date().toISOString();
  await updateDoc(doc(db, 'subOrders', subOrderId), {
    status: 'REJECTED',
    rejectReason: reason.trim() || 'Item out of stock',
    updatedAt: now,
  });
}

export async function updateSubOrderPrepTx(
  subOrderId: string,
  nextStatus: 'PREPARING' | 'PACKED'
): Promise<void> {
  const now = new Date().toISOString();
  await updateDoc(doc(db, 'subOrders', subOrderId), {
    status: nextStatus,
    ...(nextStatus === 'PREPARING' ? { preparingAt: now } : { packedAt: now }),
    updatedAt: now,
  });
}

export async function verifyShopPickupOtpTx(subOrderId: string, enteredOtp: string): Promise<void> {
  const clean = enteredOtp.trim();
  if (!clean || clean.length < 4) {
    throw new Error('Enter the 6-digit Pickup OTP shown by the rider.');
  }
  const now = new Date().toISOString();

  await runTransaction(db, async (tx) => {
    const subRef = doc(db, 'subOrders', subOrderId);
    const snap = await tx.get(subRef);
    if (!snap.exists()) throw new Error('Order not found.');
    const sub = { id: snap.id, ...(snap.data() as any) };
    if (sub.pickupOtpVerified) return;

    if (['REJECTED', 'CANCELLED', 'FAILED', 'PENDING_ACCEPTANCE', 'AWAITING_ADMIN_CONTACT'].includes(sub.status)) {
      throw new Error(`Order cannot be verified in status ${sub.status}.`);
    }
    const attempts = toSafeNumber(sub.pickupOtpAttempts, 0);
    if (attempts >= 5) {
      throw new Error('Too many wrong OTP attempts. Ask Admin to assist.');
    }

    const otpSnap = await tx.get(doc(db, 'orderOtps', sub.parentOrderId));
    const otpDoc = otpSnap.exists() ? (otpSnap.data() as any) : null;
    const expected = String(otpDoc?.pickupOtp || sub.pickupOtp || '').trim();
    if (!expected) {
      throw new Error('Pickup OTP has not been issued yet. Wait until a rider is assigned.');
    }
    if (expected !== clean) {
      tx.update(subRef, { pickupOtpAttempts: attempts + 1, updatedAt: now });
      throw new Error('Incorrect 6-digit Pickup OTP. Check the code on the rider app.');
    }
    tx.update(subRef, {
      pickupOtpVerified: true,
      pickupOtpVerifiedAt: now,
      pickupVerificationEventId: `PVE_${sub.id}_${Date.now()}`,
      pickupVerifiedShopId: sub.shopId,
      pickupVerifiedRiderId: sub.riderId || otpDoc?.assignedRiderId || '',
      status: 'PICKED_UP',
      pickedUpAt: now,
      handoverAt: now,
      updatedAt: now,
    });
  });
}

export async function toggleShopAcceptingOrders(shopId: string, isAcceptingOrders: boolean): Promise<void> {
  await updateDoc(doc(db, 'shops', shopId), {
    isAcceptingOrders,
    updatedAt: new Date().toISOString(),
  });
}
