export type AuthState = {
  sessionId: string | null;
  user: {
    id: string;
    fullName: string | null;
    email: string;
    imageUrl: string;
  } | null;
};

export type AuthClient = {
  signIn: () => void;
  signOut: () => Promise<void>;
  getToken: (forceRefresh: boolean) => Promise<string | null>;
  dispose: () => void;
};
