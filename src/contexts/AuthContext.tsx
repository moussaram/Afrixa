import { useEffect, useRef, useState, ReactNode } from 'react';
import { User, Session } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import { AuthContext, type Profile } from './auth';

// Mock authentication is opt-in so local development can exercise real Supabase Auth by default.
const DEV_MODE = import.meta.env.DEV && import.meta.env.VITE_AUTH_MOCK === 'true';

const mockUser = {
  id: 'mock-dev-user-001',
  email: 'moncompte@afrixa.dev',
  app_metadata: {},
  user_metadata: { full_name: 'Mon Compte' },
  aud: 'authenticated',
  created_at: new Date().toISOString(),
} as unknown as User;

const mockSession = {
  access_token: 'mock-token',
  refresh_token: 'mock-refresh',
  user: mockUser,
  expires_in: 999999,
  token_type: 'bearer',
} as unknown as Session;

const mockProfile: Profile = {
  id: 'mock-profile-001',
  user_id: 'mock-dev-user-001',
  nom: 'Compte',
  prenom: 'Mon',
  deuxieme_prenom: null,
  date_naissance: '1995-06-15',
  lieu_naissance: 'Abidjan',
  profession: 'Créateur de contenu',
  numero_mobile: '+225 07 00 00 00',
  mobile_verifie: true,
  email_verifie: true,
  avatar_url: 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=150&h=150&fit=crop&crop=face',
  bio: '✨ Bienvenue sur mon profil | Créateur de contenu',
  username: '@moncompte',
  nationalite: 'Ivoirienne',
  nationalite_flag: '🇨🇮',
  inscription_complete: true,
};

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const [user, setUser] = useState<User | null>(DEV_MODE ? mockUser : null);
  const [session, setSession] = useState<Session | null>(DEV_MODE ? mockSession : null);
  const [profile, setProfile] = useState<Profile | null>(DEV_MODE ? mockProfile : null);
  const [loading, setLoading] = useState(DEV_MODE ? false : true);
  const profileRequestId = useRef(0);

  const fetchProfile = async (authUser: User) => {
    const requestId = ++profileRequestId.current;
    const { data, error } = await supabase
      .from('profiles')
      .select('*')
      .eq('user_id', authUser.id)
      .single();
    if (requestId !== profileRequestId.current) return;
    if (error && error.code !== 'PGRST116') {
      console.error('Unable to load the authenticated user profile', error);
    }
    setProfile(data ? {
      ...(data as Profile),
      mobile_verifie: !!authUser.phone_confirmed_at,
      email_verifie: !!authUser.email_confirmed_at,
    } : null);
  };

  const refreshProfile = async () => {
    if (user) await fetchProfile(user);
  };

  useEffect(() => {
    if (DEV_MODE) return; // Skip auth listeners in dev mode

    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (_event, nextSession) => {
        setSession(nextSession);
        setUser(nextSession?.user ?? null);
        if (nextSession?.user) {
          // Run the profile query after the auth callback returns. Awaiting another
          // Supabase request inside onAuthStateChange can deadlock the auth client.
          const authUser = nextSession.user;
          setTimeout(() => {
            void fetchProfile(authUser).catch(error => {
              console.error('Unable to load the authenticated user profile', error);
            });
          }, 0);
        } else {
          profileRequestId.current += 1;
          setProfile(null);
        }
        setLoading(false);
      }
    );

    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
      setUser(session?.user ?? null);
      if (session?.user) {
        void fetchProfile(session.user).catch(error => {
          console.error('Unable to load the authenticated user profile', error);
        });
      }
      setLoading(false);
    }).catch(error => {
      console.error('Unable to restore the Supabase session', error);
      setSession(null);
      setUser(null);
      setProfile(null);
      setLoading(false);
    });

    return () => subscription.unsubscribe();
  }, []);

  const signOut = async () => {
    if (user && !DEV_MODE) {
      const { error } = await supabase.from('user_fcm_tokens')
        .delete().eq('user_id', user.id).eq('platform', 'web_fid');
      if (error) console.error('Failed to remove this account’s push installation before sign-out', error);
    }
    await supabase.auth.signOut();
  };

  return (
    <AuthContext.Provider value={{ user, session, profile, loading, signOut, refreshProfile }}>
      {children}
    </AuthContext.Provider>
  );
};
