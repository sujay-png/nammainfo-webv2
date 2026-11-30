"use client";

import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { User } from "@supabase/supabase-js";
import { createClient } from "@/supabase/client";
import { getCurrentUser } from "@/supabase/current-user";
import type { Profile } from "@/supabase/database-types";

interface CurrentProfileState {
  user: User | null;
  profile: Profile | null;
  loading: boolean;
  setProfile: React.Dispatch<React.SetStateAction<Profile | null>>;
  refresh: () => Promise<Profile | null>;
}

const CurrentProfileContext = createContext<CurrentProfileState>({
  user: null,
  profile: null,
  loading: true,
  setProfile: () => {},
  refresh: async () => null,
});

export function CurrentProfileProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (): Promise<Profile | null> => {
    const supabase = createClient();
    const currentUser = await getCurrentUser();
    if (!currentUser) {
      setUser(null);
      setProfile(null);
      setLoading(false);
      return null;
    }

    setUser(currentUser);

    const isEmployee =
      (currentUser.user_metadata as { role?: string } | undefined)?.role === "employee";

    if (isEmployee) {
      const { data } = await supabase
        .from("profiles")
        .select("*")
        .eq("id", currentUser.id)
        .maybeSingle();
      const loaded = (data as unknown as Profile) || null;
      setProfile(loaded);
      setLoading(false);
      return loaded;
    }

    const { data } = await supabase
      .from("profiles")
      .select("*")
      .eq("id", currentUser.id)
      .maybeSingle();
    const loaded = (data as unknown as Profile) || null;
    setProfile(loaded);
    setLoading(false);
    return loaded;
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <CurrentProfileContext.Provider
      value={{
        user,
        profile,
        loading,
        setProfile,
        refresh: load,
      }}
    >
      {children}
    </CurrentProfileContext.Provider>
  );
}

export function useCurrentProfile() {
  return useContext(CurrentProfileContext);
}
