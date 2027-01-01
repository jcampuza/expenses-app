import { Errored } from "solid-js";
import { pageRoutes } from "virtual:file-routes";
import { createRouter } from "@solidjs/router";
import { fileRoutes } from "@solidjs/router/fs";
import { AuthProvider, ConvexAuth, useAuthState } from "@/lib/auth";
import { ConvexSessionProvider } from "@/lib/convex";
import { PersistGate } from "@/lib/persist-user";
import { Toaster } from "@/components/ui/toaster";
import { RouteError } from "@/components/RouteError";
import "@/styles/globals.css";

const Router = createRouter({ routes: fileRoutes(pageRoutes) });

export default function App() {
  return (
    <AuthProvider>
      <SessionApp />
    </AuthProvider>
  );
}

function SessionApp() {
  const state = useAuthState();
  return (
    <ConvexSessionProvider sessionKey={state().sessionId ?? "signed-out"}>
      {() => (
        <ConvexAuth>
          <PersistGate>
            <Errored
              fallback={(err, reset) => (
                <RouteError error={err()} reset={reset} />
              )}
            >
              <Router>
                {(props) => (
                  <>
                    {props.children}
                    <Toaster />
                  </>
                )}
              </Router>
            </Errored>
          </PersistGate>
        </ConvexAuth>
      )}
    </ConvexSessionProvider>
  );
}
