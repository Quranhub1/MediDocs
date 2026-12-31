import React, { createContext, useContext, useState, useEffect } from 'react';
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  GoogleAuthProvider,
  signInWithPopup,
  getAdditionalUserInfo,
  signInAnonymously,
  signOut,
  onAuthStateChanged,
  sendPasswordResetEmail,
  setPersistence,
  browserLocalPersistence
} from 'firebase/auth';
import { doc, setDoc, getDoc, onSnapshot, serverTimestamp, updateDoc } from 'firebase/firestore';
import { auth, db } from '../firebase';

const AuthContext = createContext();

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

const restoreAdminState = async (user) => {
  if (!user) return { isAdmin: false };

  try {
    const token = await user.getIdToken();
    const response = await fetch('/api/admin/status', {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` }
    });

    if (!response.ok) {
      console.warn('Admin status check failed:', response.status);
      return { isAdmin: false };
    }

    const data = await response.json();
    return {
      isAdmin: data.isAdmin === true,
      profile: data.profile || null
    };
  } catch (error) {
    console.warn('Unable to restore admin state:', error);
    return { isAdmin: false };
  }
};

export const AuthProvider = ({ children }) => {
  const [currentUser, setCurrentUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [userProfile, setUserProfile] = useState(null);
  const [isBanned, setIsBanned] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);

  useEffect(() => {
    if (!auth || !db) {
      console.warn('Firebase not initialized - skipping auth state listener');
      setLoading(false);
      return;
    }

    let active = true;

    const initializeAuth = async () => {
      try {
        // Explicitly persist the Firebase session across hard refreshes and browser restarts.
        await setPersistence(auth, browserLocalPersistence);
      } catch (error) {
        console.warn('Could not enable local Firebase auth persistence:', error);
      }

      const unsubscribe = onAuthStateChanged(auth, async (user) => {
        if (!active) return;
        setCurrentUser(user);
        setIsBanned(false);
        setIsAdmin(false);

        if (user?.isAnonymous) {
          // Match Studypedia's startup model: establish a Firebase Auth
          // identity before any Firestore-dependent UI is allowed to run.
          // Anonymous users can access public resource data and collection
          // queries that require request.auth, but must not create user-scoped
          // study data or receive a Firestore profile read.
          setUserProfile(null);
          setIsBanned(false);
          setIsAdmin(false);
          if (active) setLoading(false);
          return;
        }

        if (user) {
          try {
            // The server is authoritative for admin identity. It re-applies lifetime
            // admin fields in Firestore, so a hard refresh cannot downgrade the account.
            const adminState = await restoreAdminState(user);
            if (!active) return;
            setIsAdmin(adminState.isAdmin);

            const userDoc = await getDoc(doc(db, 'users', user.uid));
            if (!active) return;
            if (userDoc.exists()) {
              const profile = userDoc.data();
              setUserProfile(profile);
              setIsBanned(!!profile.banned);
            } else if (adminState.profile) {
              setUserProfile(adminState.profile);
              setIsBanned(!!adminState.profile.banned);
            } else {
              setUserProfile(null);
              setIsBanned(false);
            }
          } catch (error) {
            console.error('Error fetching user profile:', error);
            if (!active) return;
            setUserProfile(null);
            setIsBanned(false);
          }
        } else {
          setUserProfile(null);
          setIsBanned(false);
          try {
            console.info('[AUTH] No Firebase user; establishing anonymous session before rendering app data.');
            await signInAnonymously(auth);
            // onAuthStateChanged will run again with the anonymous user and
            // finish startup there. Do not mark auth ready prematurely.
            return;
          } catch (error) {
            if (error?.code === 'auth/admin-restricted-operation') {
              // Anonymous auth is disabled in this Firebase project. Public
              // content can still render; account-only features stay gated.
              console.info('[AUTH] Anonymous sign-in is disabled in Firebase Authentication; continuing without an anonymous session.');
            } else {
              console.warn('[AUTH] Anonymous sign-in unavailable:', error?.message || error);
            }
          }
        }

        if (active) setLoading(false);
      });

      return unsubscribe;
    };

    let unsubscribe;
    initializeAuth().then((cleanup) => {
      unsubscribe = cleanup;
    });

    return () => {
      active = false;
      if (unsubscribe) unsubscribe();
    };
  }, []);

  // Keep the signed-in user's profile synchronized with Firestore. Admin payment
  // approvals update this document from a separate session; the listener ensures
  // subscription access changes reach an already-open user page immediately.
  useEffect(() => {
    if (!auth || !db || !currentUser || currentUser.isAnonymous) return undefined;

    const unsubscribe = onSnapshot(
      doc(db, 'users', currentUser.uid),
      (snapshot) => {
        if (!snapshot.exists()) return;
        const profile = snapshot.data();
        setUserProfile(profile);
        setIsBanned(!!profile.banned);
      },
      (error) => console.error('Live user profile listener failed:', error)
    );

    return unsubscribe;
  }, [currentUser]);

  const register = async (email, password, name, phone = '') => {
    try {
      const userCredential = await createUserWithEmailAndPassword(auth, email, password);
      const user = userCredential.user;
      
      await setDoc(doc(db, 'users', user.uid), {
        uid: user.uid,
        email,
        name,
        phone,
        createdAt: serverTimestamp(),
        lastLoginAt: serverTimestamp(),
        role: 'user',
        subscription: 'free',
        subscriptionApproved: false,
        subscriptionStatus: 'inactive',
        banned: false
      });
      
      try {
        const idToken = await user.getIdToken();
        const response = await fetch('/api/notify/email', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`
          },
          body: JSON.stringify({
            to: 'kaigwaakram123@gmail.com',
            eventType: 'User Signup',
            userName: name
          })
        });
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          console.warn('Signup email notification failed:', data.error || response.statusText);
        }
      } catch (emailError) {
        console.error('Failed to send signup notification email:', emailError);
      }
      
      return { success: true, user };
    } catch (error) {
      return { success: false, error: error.message };
    }
  };

  const registerWithGoogle = async () => {
    try {
      if (!auth || !db) throw new Error('Authentication is not configured. Please try again later.');
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      const userCredential = await signInWithPopup(auth, provider);
      const user = userCredential.user;
      const additionalInfo = getAdditionalUserInfo(userCredential);
      const profileRef = doc(db, 'users', user.uid);
      const profileSnapshot = await getDoc(profileRef);

      if (additionalInfo?.isNewUser || !profileSnapshot.exists()) {
        const name = user.displayName || user.email?.split('@')[0] || 'Student';
        await setDoc(profileRef, {
          uid: user.uid,
          email: user.email || '',
          name,
          phone: user.phoneNumber || '',
          photoURL: user.photoURL || '',
          createdAt: serverTimestamp(),
          lastLoginAt: serverTimestamp(),
          role: 'user',
          subscription: 'free',
          subscriptionApproved: false,
          subscriptionStatus: 'inactive',
          banned: false
        }, { merge: true });

        try {
          const idToken = await user.getIdToken();
          const response = await fetch('/api/notify/email', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
            body: JSON.stringify({ to: 'kaigwaakram123@gmail.com', eventType: 'User Signup', userName: name })
          });
          if (!response.ok) console.warn('Google signup notification failed:', response.statusText);
        } catch (emailError) {
          console.warn('Google signup notification could not be sent:', emailError);
        }
      } else {
        await setDoc(profileRef, { lastLoginAt: serverTimestamp() }, { merge: true });
      }

      return { success: true, user };
    } catch (error) {
      console.error('Google signup failed:', error);
      return { success: false, error: error.code === 'auth/popup-closed-by-user' ? 'Google sign-up was cancelled.' : error.message };
    }
  };

  const login = async (email, password) => {
    try {
      const userCredential = await signInWithEmailAndPassword(auth, email, password);

      // Record the successful login using Firestore's server clock.
      // Keep login successful even if this non-critical analytics write fails.
      try {
        await setDoc(doc(db, 'users', userCredential.user.uid), {
          uid: userCredential.user.uid,
          email: userCredential.user.email || email,
          lastLoginAt: serverTimestamp()
        }, { merge: true });
      } catch (trackingError) {
        console.error('Could not record user last login:', trackingError);
      }

      try {
        const idToken = await userCredential.user.getIdToken();
        const response = await fetch('/api/notify/email', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`
          },
          body: JSON.stringify({
            to: 'kaigwaakram123@gmail.com',
            eventType: 'User Login',
            userName: userCredential.user.displayName || 'User'
          })
        });
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          console.warn('Login email notification failed:', data.error || response.statusText);
        }
      } catch (emailError) {
        console.error('Failed to send login notification email:', emailError);
      }
      
      return { success: true, user: userCredential.user };
    } catch (error) {
      return { success: false, error: error.message };
    }
  };

  const logout = async () => {
    try {
      // Close the analytics session while the Firebase ID token is still valid.
      // The tracker cleanup is retained as a fallback for tab closes/navigation.
      const user = auth?.currentUser;
      if (user && !user.isAnonymous) {
        const storageKey = `medidocs_activity_session_${user.uid}`;
        let sessionId = '';
        try { sessionId = window.sessionStorage.getItem(storageKey) || ''; } catch {}
        if (sessionId) {
          try {
            const token = await user.getIdToken();
            const response = await fetch('/api/activity/session', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify({ action: 'end', sessionId }),
              keepalive: true
            });
            if (!response.ok) {
              const result = await response.json().catch(() => ({}));
              console.warn('[ACTIVITY] Logout event was not accepted:', result.error || response.status);
            } else {
              console.info('[ACTIVITY] Logout event recorded.');
            }
          } catch (trackingError) {
            console.warn('[ACTIVITY] Could not record logout before sign-out:', trackingError?.message || trackingError);
          }
        }
      }
      await signOut(auth);
      setUserProfile(null);
      setIsBanned(false);
      setIsAdmin(false);
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  };

  const resetPassword = async (email) => {
    try {
      await sendPasswordResetEmail(auth, email);
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  };

  const createUser = async (email, password, name, phone = '') => {
    try {
      const userCredential = await createUserWithEmailAndPassword(auth, email, password);
      const user = userCredential.user;
      
      await setDoc(doc(db, 'users', user.uid), {
        uid: user.uid,
        email,
        name,
        phone,
        createdAt: serverTimestamp(),
        role: 'user',
        subscription: 'free',
        subscriptionApproved: false,
        subscriptionStatus: 'inactive',
        banned: false
      });
      
      return { success: true, user: userCredential.user };
    } catch (error) {
      return { success: false, error: error.message };
    }
  };

  const banUser = async (userId, banned) => {
    try {
      const nextBannedState = !banned;
      const userDocRef = doc(db, 'users', userId);
      await updateDoc(userDocRef, { banned: nextBannedState });
      try {
        const token = await currentUser?.getIdToken();
        if (token) {
          const response = await fetch('/api/admin/audit-log', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({
              action: nextBannedState ? 'user.banned' : 'user.unbanned',
              targetType: 'user',
              targetId: userId
            })
          });
          if (!response.ok) console.warn('[ADMIN_AUDIT] User status change was not recorded.');
        }
      } catch (auditError) {
        console.warn('[ADMIN_AUDIT] Could not record user status change:', auditError?.message || auditError);
      }
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  };

  const updateUserSubscription = async (userId, subscriptionData) => {
    try {
      const userDocRef = doc(db, 'users', userId);
      await updateDoc(userDocRef, subscriptionData);
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  };

  const refreshUserProfile = async () => {
    if (!auth || !db || !currentUser) return null;
    try {
      const adminState = await restoreAdminState(currentUser);
      setIsAdmin(adminState.isAdmin);

      const userDoc = await getDoc(doc(db, 'users', currentUser.uid));
      if (userDoc.exists()) {
        const profile = userDoc.data();
        setUserProfile(profile);
        setIsBanned(!!profile.banned);
        return profile;
      }
      if (adminState.profile) {
        setUserProfile(adminState.profile);
        setIsBanned(!!adminState.profile.banned);
        return adminState.profile;
      }
    } catch (error) {
      console.error('Error refreshing user profile:', error);
    }
    return null;
  };

  const value = {
    currentUser,
    isAuthenticated: !!currentUser && !currentUser.isAnonymous,
    userProfile,
    isBanned,
    isAdmin,
    refreshUserProfile,
    register,
    registerWithGoogle,
    signInWithGoogle: registerWithGoogle,
    login,
    logout,
    resetPassword,
    createUser,
    banUser,
    updateUserSubscription,
    loading
  };

  return (
    <AuthContext.Provider value={value}>
      {!loading && children}
    </AuthContext.Provider>
  );
};

export default AuthContext;
