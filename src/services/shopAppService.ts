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
      status: 'ACCEPTED',
      stockReserved: true,
      acceptedAt: now,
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
      status: allAccepted ? 'shop_accepted' : 'partially_accepted',
      fulfillmentStage: 'SHOP_ACCEPTED',
      acceptedAt: now,
      updatedAt: now,
    }).catch(() => {});

    // Note: Admin / Rider dispatch picks up once all shops accept
    void shopName;
    void subOrderNumber;
    void actorUid;
  }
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
  if (!clean) throw new Error('Enter the 4-digit Pickup OTP shown by the rider.');
  const now = new Date().toISOString();

  await runTransaction(db, async (tx) => {
    const subRef = doc(db, 'subOrders', subOrderId);
    const snap = await tx.get(subRef);
    if (!snap.exists()) throw new Error('Order not found.');
    const sub = snap.data() as SubOrder;
    if (sub.pickupOtpVerified) return;
    if (sub.pickupOtp && String(sub.pickupOtp).trim() !== clean) {
      throw new Error('Incorrect Pickup OTP. Check the code on the rider app.');
    }
    tx.update(subRef, {
      pickupOtpVerified: true,
      pickupOtpVerifiedAt: now,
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
