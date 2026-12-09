import AsyncStorage from '@react-native-async-storage/async-storage';
import { getApps, initializeApp } from 'firebase/app';
import { getAuth, initializeAuth } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';

export const firebaseConfig = {
  apiKey: 'AIzaSyDkyo7HCnxjlNUdTWenoNsHWDboecAHgdM',
  authDomain: 'gozi-4d81e.firebaseapp.com',
  projectId: 'gozi-4d81e',
  storageBucket: 'gozi-4d81e.firebasestorage.app',
  messagingSenderId: '238036732699',
  appId: '1:238036732699:web:43efbdb9c1b906c1e5e1be',
};

const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0];

let authInstance;
try {
  // @ts-ignore RN persistence
  const { getReactNativePersistence } = require('firebase/auth');
  authInstance = initializeAuth(app, {
    persistence: getReactNativePersistence(AsyncStorage),
  });
} catch {
  authInstance = getAuth(app);
}

export const auth = authInstance;
export const db = getFirestore(app);
export default app;
