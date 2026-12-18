import { useFocusEffect } from "@react-navigation/native";
import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";

export function useFromNotification() {
  const { from, nav, date, end } = useLocalSearchParams<{ from?: string; nav?: string; date?: string; end?: string }>();
  const latest = useRef({ from, nav, date, end });
  latest.current = { from, nav, date, end };
  const consumed = useRef<string | undefined>(undefined);
  const freshDate = useRef<string | undefined>(undefined);
  const wantsEnd = useRef(false);
  const [fromNotif, setFromNotif] = useState(false);

  const consume = () => {
    const c = latest.current;
    if (c.from === "notifications" && c.nav && c.nav !== consumed.current) {
      consumed.current = c.nav;
      freshDate.current = c.date;
      wantsEnd.current = c.end === "1";
      setFromNotif(true);
    }
  };

  useFocusEffect(
    useCallback(() => {
      consume();
      return () => {
        setFromNotif(false);
        freshDate.current = undefined;
        wantsEnd.current = false;
      };
    }, []),
  );
  useEffect(consume, [from, nav]);

  return { fromNotif, freshDate, wantsEnd };
}
