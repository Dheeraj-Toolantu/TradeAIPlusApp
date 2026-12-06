import { initializeApp, getApps, getApp, type FirebaseApp } from "firebase/app";
import { getFirestore, type Firestore } from "firebase/firestore";

/**
 * The SAME Firestore database as TradePlusAI (project tradepulseai-b7687): the PDL-BF journal
 * (pdlBfJournal), signals (pdlBfSignals), configuration (settings/pdlBfConfig) and the Smart Scalper
 * paper orders (orders, openTrades, exitedTrades ...). Override with the FIREBASE_* variables.
 * These are Firebase web-app identifiers (public by design); access is governed by firestore.rules.
 */
export const firebaseConfig = {
  apiKey: process.env.FIREBASE_API_KEY ?? "AIzaSyDNdteqt-0ScgYKFWrCYmT0PVjo_E5VJcE",
  authDomain: process.env.FIREBASE_AUTH_DOMAIN ?? "tradepulseai-b7687.firebaseapp.com",
  projectId: process.env.FIREBASE_PROJECT_ID ?? "tradepulseai-b7687",
  storageBucket: process.env.FIREBASE_STORAGE_BUCKET ?? "tradepulseai-b7687.firebasestorage.app",
  messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID ?? "128231739431",
  appId: process.env.FIREBASE_APP_ID ?? "1:128231739431:web:fe677610c8635800c97e02",
};

export const app: FirebaseApp = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const db: Firestore = getFirestore(app);
