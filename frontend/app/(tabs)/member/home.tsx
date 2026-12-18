import AsyncStorage from "@react-native-async-storage/async-storage";
import { useFocusEffect } from "@react-navigation/native";
import { router, useLocalSearchParams } from "expo-router";
import { useCallback, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Animated,
  Dimensions,
  Image,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import * as Application from "expo-application";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Colors } from "../../../constants/Colors";
import { useFromNotification } from "../../../hooks/useFromNotification";
import { API_URL, APP_STORE_URL, PLAY_STORE_URL } from "../../../constants/api";
import { getWeekDates, toDateKey } from "../../../hooks/useApi";

interface ThisWeekSchedule {
  scheduleId: number;
  date: string;
  startTime: string;
  endTime: string;
  status?: string;
}
interface MemberHomeData {
  member: {
    id: number;
    name: string;
    trainerName?: string;
    trainerPlan?: string;
    ptExpDate?: string;
    goal?: string;
    weight?: number;
    muscleMass?: number;
  };
  ptRemaining: number;
  ptTotal: number;
  nextSchedule: string | null;
  dDay: number | null;
}

interface Noti {
  notificationId: number;
  type: string;
  content: string;
  isRead: boolean;
  createdAt: string;
}

const NOTI_ICON: Record<string, string> = {
  WORKOUT_LOG: "💪",
  SCHEDULE: "📅",
  FEEDBACK: "💬",
  PT_EXPIRY: "⏰",
  GENERAL: "🔔",
};

const formatTime = (time?: string) => {
  if (!time) return "";
  return String(time).slice(0, 5);
};

export default function MemberHomeScreen() {
  const { from: fromParam } = useLocalSearchParams<{ from?: string }>();
  const { fromNotif: fromNotifications, freshDate } = useFromNotification();
  const [data, setData] = useState<MemberHomeData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [showTrainerConnect, setShowTrainerConnect] = useState(false);
  const [trainerCode, setTrainerCode] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [thisWeek, setThisWeek] = useState<ThisWeekSchedule[]>([]);
  const [notifications, setNotifications] = useState<Noti[]>([]);
  const [weekWorkoutDates, setWeekWorkoutDates] = useState<Set<string>>(
    new Set(),
  );
  const [bodyLogs, setBodyLogs] = useState<
    {
      date: string;
      weight: number | null;
      bodyFat: number | null;
      muscleMass: number | null;
    }[]
  >([]);
  const [latestFeedback, setLatestFeedback] = useState<{
    trainerName: string;
    content: string;
    date: string;
  } | null>(null);
  const [latestNotice, setLatestNotice] = useState<{
    id: number;
    content: string;
    createdAt: string;
  } | null>(null);
  const [latestWorkoutFeedback, setLatestWorkoutFeedback] = useState<{
    content: string;
    date: string;
    trainerName: string;
  } | null>(null);
  const [missions, setMissions] = useState<
    { id: number; content: string; isDone: boolean; trainerName: string }[]
  >([]);
  const insets = useSafeAreaInsets();
  const NOTICE_W = Dimensions.get("window").width;
  const [noticePanel, setNoticePanel] = useState(false);
  const [notices, setNotices] = useState<
    { id: number; content: string; createdAt: string; broadcast?: boolean }[]
  >([]);
  const [noticesLoading, setNoticesLoading] = useState(false);
  const noticeSlide = useRef(new Animated.Value(NOTICE_W)).current;
  const openNoticePanel = async () => {
    noticeSlide.setValue(NOTICE_W);
    setNoticePanel(true);
    Animated.timing(noticeSlide, { toValue: 0, duration: 280, useNativeDriver: true }).start();
    setNoticesLoading(true);
    try {
      const jwt = await AsyncStorage.getItem("jwt");
      const res = await fetch(`${API_URL}/api/member/notices`, {
        headers: { Authorization: `Bearer ${jwt}` },
      });
      if (res.ok) setNotices(await res.json());
    } catch {
    } finally {
      setNoticesLoading(false);
    }
  };
  const closeNoticePanel = () => {
    Animated.timing(noticeSlide, { toValue: NOTICE_W, duration: 240, useNativeDriver: true }).start(() => setNoticePanel(false));
  };
  const [eventPopupVisible, setEventPopupVisible] = useState(false);

  const fetchHome = async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    try {
      const jwt = await AsyncStorage.getItem("jwt");
      const headers = { Authorization: `Bearer ${jwt}` };
      const [homeRes, weekRes, notiRes] = await Promise.all([
        fetch(`${API_URL}/api/member/home`, { headers }),
        fetch(`${API_URL}/api/member/schedule/this-week`, { headers }),
        fetch(`${API_URL}/api/notifications`, { headers }),
      ]);
      if (!homeRes.ok) {
        const errText = await homeRes.text().catch(() => "");
        throw new Error(
          `서버 오류 (${homeRes.status})${errText ? ": " + errText.slice(0, 120) : ""}`,
        );
      }
      const homeData = await homeRes.json();
      setData(homeData);

      // 이번 주 운동 날짜 + 체중 로그 + 최근 피드백 병렬 조회
      const thisMonday = getWeekDates(0)[0];
      const thisSunday = getWeekDates(0)[6];
      const fromKey = toDateKey(thisMonday);
      const toKey = toDateKey(thisSunday);
      try {
        const [fitlogRes, bodylogRes, feedbackRes, missionsRes, noticeRes] =
          await Promise.all([
            fetch(`${API_URL}/api/fitlog/me?from=${fromKey}&to=${toKey}`, {
              headers,
            }),
            fetch(`${API_URL}/api/bodylog/me`, { headers }),
            fetch(`${API_URL}/api/diet/feedback/latest`, { headers }),
            fetch(`${API_URL}/api/missions/my`, { headers }),
            fetch(`${API_URL}/api/member/notices/latest`, { headers }),
          ]);
        if (fitlogRes.ok) {
          try {
            const logs: any[] = await fitlogRes.json();
            const dates = new Set(
              logs.map((l: any) =>
                String(l.date ?? l.logDate ?? "").slice(0, 10),
              ),
            );
            setWeekWorkoutDates(dates);
            // 오늘 개인운동 피드백만 표시
            const todayStr = toDateKey(new Date());
            const todayFeedback = logs.find(
              (l: any) =>
                l.feedback &&
                String(l.feedback).trim() &&
                String(l.date ?? l.logDate ?? "").slice(0, 10) === todayStr &&
                (l.workoutType === "PERSONAL" || !l.workoutType),
            );
            setLatestWorkoutFeedback(
              todayFeedback
                ? {
                    content: todayFeedback.feedback,
                    date: todayStr,
                    trainerName: todayFeedback.trainerName ?? "",
                  }
                : null,
            );
          } catch {}
        }
        if (bodylogRes.ok) {
          try {
            const logs: any[] = await bodylogRes.json();
            setBodyLogs(
              logs.map((l: any) => ({
                date: l.date,
                weight: l.weight ?? null,
                bodyFat: l.bodyFat ?? null,
                muscleMass: l.muscleMass ?? null,
              })),
            );
          } catch {}
        }
        if (feedbackRes.ok && feedbackRes.status !== 204) {
          try {
            const fb = await feedbackRes.json();
            const todayStr = toDateKey(new Date());
            setLatestFeedback(
              fb && fb.date === todayStr
                ? {
                    trainerName: fb.trainerName,
                    content: fb.content,
                    date: fb.date,
                  }
                : null,
            );
          } catch {}
        }
        if (missionsRes.ok) {
          try {
            const ms: any[] = await missionsRes.json();
            setMissions(
              ms.slice(0, 10).map((m: any) => ({
                id: m.id,
                content: m.content,
                isDone: m.isDone,
                trainerName: m.trainerName,
              })),
            );
          } catch {}
        }
        if (noticeRes.ok && noticeRes.status !== 204) {
          try {
            setLatestNotice(await noticeRes.json());
          } catch {}
        } else {
          setLatestNotice(null);
        }
      } catch {}
      if (weekRes.ok) setThisWeek(await weekRes.json());
      if (notiRes.ok) setNotifications((await notiRes.json()).slice(0, 10));
    } catch (e: any) {
      console.error("[MemberHome] fetchHome 오류:", e);
      Alert.alert("오류", e?.message ?? "데이터를 불러오지 못했어요.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  const connectTrainer = async () => {
    if (!trainerCode.trim()) {
      Alert.alert("오류", "트레이너 코드를 입력해주세요.");
      return;
    }
    setConnecting(true);
    try {
      const jwt = await AsyncStorage.getItem("jwt");
      const res = await fetch(`${API_URL}/api/member/connect-trainer`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${jwt}`,
        },
        body: JSON.stringify({ trainerCode: trainerCode.trim().toUpperCase() }),
      });
      const result = await res.json();
      if (!res.ok) {
        const msg = result.message || "연결 실패";
        if (msg.includes("무료 플랜") || msg.includes("회원 3명")) {
          Alert.alert(
            "연결 불가",
            "이 트레이너는 현재 회원이 가득 찼어요.\n트레이너에게 문의해주세요.",
          );
        } else {
          Alert.alert("오류", msg);
        }
        return;
      }
      setTrainerCode("");
      setShowTrainerConnect(false);
      await fetchHome();
      Alert.alert("연결 완료", `${result.trainerName} 트레이너와 연결됐어요!`);
    } catch (e: any) {
      Alert.alert("오류", e.message);
    } finally {
      setConnecting(false);
    }
  };

  const toggleMission = async (missionId: number) => {
    try {
      const jwt = await AsyncStorage.getItem("jwt");
      const res = await fetch(`${API_URL}/api/missions/${missionId}/done`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${jwt}` },
      });
      if (res.ok) {
        setMissions((prev) =>
          prev.map((m) => (m.id === missionId ? { ...m, isDone: true } : m)),
        );
      }
    } catch {}
  };


  useFocusEffect(
    useCallback(() => {
      fetchHome();
    }, []),
  );

  useFocusEffect(
    useCallback(() => {
      (async () => {
        const now = new Date();
        const isAugust = now.getMonth() === 7;
        if (!isAugust) return;
        const today = now.toISOString().slice(0, 10);
        const dismissed = await AsyncStorage.getItem("event_popup_dismissed");
        if (dismissed !== today) setEventPopupVisible(true);
      })();
    }, []),
  );

  const updateChecked = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (updateChecked.current) return;
      updateChecked.current = true;
      (async () => {
        try {
          const CURRENT_VERSION = Application.nativeApplicationVersion ?? "0.0.0";
          const parseVer = (v: string) => v.split(".").map(Number);
          const isNewer = (a: string, b: string) => {
            const [a1, a2, a3] = parseVer(a);
            const [b1, b2, b3] = parseVer(b);
            return a1 > b1 || (a1 === b1 && a2 > b2) || (a1 === b1 && a2 === b2 && a3 > b3);
          };
          // 서버 최소버전 + 앱스토어(iOS) 최신버전 중 더 높은 값을 기준으로 안내
          let latest: string | undefined;
          try {
            const vRes = await fetch(`${API_URL}/api/app/version`);
            if (vRes.ok) {
              const vJson = await vRes.json();
              latest = vJson.minVersion;
            }
          } catch {}
          if (Platform.OS === "ios") {
            try {
              const res = await fetch(`https://itunes.apple.com/lookup?id=6769366090&country=kr&t=${Date.now()}`);
              const json = await res.json();
              const storeVer: string | undefined = json.results?.[0]?.version;
              if (storeVer && (!latest || isNewer(storeVer, latest))) latest = storeVer;
            } catch {}
          }
          if (latest && isNewer(latest, CURRENT_VERSION)) {
            Alert.alert(
              "업데이트 안내",
              `새 버전(${latest})이 출시됐어요!\n업데이트 후 이용해주세요.`,
              [
                { text: "나중에" },
                { text: "업데이트", onPress: () => Linking.openURL(Platform.OS === "android" ? PLAY_STORE_URL : APP_STORE_URL) },
              ],
            );
          }
        } catch {}
      })();
    }, []),
  );

  if (loading) {
    return (
      <View
        style={{
          flex: 1,
          justifyContent: "center",
          alignItems: "center",
          backgroundColor: "#fff",
        }}
      >
        <ActivityIndicator color={Colors.green} size="large" />
      </View>
    );
  }

  const ptPct =
    data && data.ptTotal > 0
      ? Math.min((data.ptRemaining / data.ptTotal) * 100, 100)
      : 0;
  const lastBodyLog =
    bodyLogs.length > 0 ? bodyLogs[bodyLogs.length - 1] : null;
  const prevBodyLog =
    bodyLogs.length > 1 ? bodyLogs[bodyLogs.length - 2] : null;
  const weightDiff =
    lastBodyLog?.weight != null && prevBodyLog?.weight != null
      ? Math.round((lastBodyLog.weight - prevBodyLog.weight) * 10) / 10
      : null;
  const bodyFatDiff =
    lastBodyLog?.bodyFat != null && prevBodyLog?.bodyFat != null
      ? Math.round((lastBodyLog.bodyFat - prevBodyLog.bodyFat) * 10) / 10
      : null;
  const muscleMassDiff =
    lastBodyLog?.muscleMass != null && prevBodyLog?.muscleMass != null
      ? Math.round((lastBodyLog.muscleMass - prevBodyLog.muscleMass) * 10) / 10
      : null;

  // 종료시간이 지난 수업 제외
  const now = new Date();
  const activeThisWeek = thisWeek.filter((s) => {
    const end = new Date(`${s.date}T${String(s.endTime).slice(0, 5)}:00`);
    return end > now;
  });

  return (
    <>
      <ScrollView
        style={{ flex: 1, backgroundColor: "#fff" }}
        contentContainerStyle={{
          paddingHorizontal: 12,
          paddingTop: 68,
          paddingBottom: 32,
        }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => fetchHome(true)}
            tintColor={Colors.green}
          />
        }
      >
        {/* 인사 + 알림 버튼 */}
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "flex-start",
            marginBottom: 20,
            paddingLeft: 8,
          }}
        >
          <View>
            {fromNotifications && (
              <TouchableOpacity
                onPress={() => router.push("/(tabs)/member/notifications" as any)}
                hitSlop={{ top: 12, bottom: 12, left: 12, right: 24 }}
                style={{ flexDirection: "row", alignItems: "center", alignSelf: "flex-start", height: 44, marginBottom: 4, gap: 2, paddingRight: 12 }}
              >
                <Text style={{ fontSize: 28, color: Colors.green, lineHeight: 32 }}>‹</Text>
                <Text style={{ fontSize: 15, color: Colors.green, fontWeight: "600" }}>알림</Text>
              </TouchableOpacity>
            )}
            <Text
              style={{ fontSize: 14, color: Colors.textMuted, marginBottom: 2 }}
            >
              안녕하세요
            </Text>
            <Text
              style={{ fontSize: 24, fontWeight: "800", color: Colors.text }}
            >
              {data?.member.name}님
            </Text>
            {data?.member.trainerName && (
              <Text
                style={{ fontSize: 12, color: Colors.textMuted, marginTop: 2 }}
              >
                담당: {data.member.trainerName} 트레이너
              </Text>
            )}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <TouchableOpacity
              onPress={openNoticePanel}
              style={{
                height: 36,
                paddingHorizontal: 14,
                justifyContent: "center",
                alignItems: "center",
                backgroundColor: Colors.bgSub,
                borderRadius: 18,
                borderWidth: 1,
                borderColor: Colors.border,
              }}
            >
              <Text style={{ fontSize: 13, fontWeight: "700", color: Colors.textSub }}>공지</Text>
            </TouchableOpacity>
          <TouchableOpacity
            onPress={() => router.push("/(tabs)/member/notifications")}
            style={{
              width: 36,
              height: 36,
              justifyContent: "center",
              alignItems: "center",
              backgroundColor:
                notifications.filter((n) => !n.isRead).length > 0
                  ? "#EFF6FF"
                  : Colors.bgSub,
              borderRadius: 18,
              borderWidth: 1,
              borderColor:
                notifications.filter((n) => !n.isRead).length > 0
                  ? Colors.blue + "44"
                  : Colors.border,
            }}
          >
            {/* 종 아이콘 */}
            <View
              style={{
                width: 16,
                height: 16,
                justifyContent: "center",
                alignItems: "center",
              }}
            >
              <View
                style={{
                  width: 10,
                  height: 8,
                  backgroundColor:
                    notifications.filter((n) => !n.isRead).length > 0
                      ? Colors.blue
                      : Colors.textMuted,
                  borderRadius: 5,
                  borderBottomLeftRadius: 0,
                  borderBottomRightRadius: 0,
                }}
              />
              <View
                style={{
                  width: 12,
                  height: 2.5,
                  backgroundColor:
                    notifications.filter((n) => !n.isRead).length > 0
                      ? Colors.blue
                      : Colors.textMuted,
                  borderRadius: 1,
                }}
              />
              <View
                style={{
                  width: 4,
                  height: 4,
                  borderRadius: 2,
                  borderWidth: 1.5,
                  borderColor:
                    notifications.filter((n) => !n.isRead).length > 0
                      ? Colors.blue
                      : Colors.textMuted,
                  marginTop: 1,
                }}
              />
            </View>
            {notifications.filter((n) => !n.isRead).length > 0 && (
              <View
                style={{
                  position: "absolute",
                  top: 4,
                  right: 4,
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  backgroundColor: Colors.blue,
                }}
              />
            )}
          </TouchableOpacity>
          </View>
        </View>

        {/* 트레이너 미연결 시 연결 버튼 */}
        {!data?.member.trainerName && (
          <TouchableOpacity
            onPress={() => setShowTrainerConnect(true)}
            style={{
              backgroundColor: Colors.greenLight,
              borderWidth: 1,
              borderColor: Colors.green + "44",
              borderRadius: 14,
              padding: 16,
              marginBottom: 12,
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
            }}
          >
            <View
              style={{
                width: 40,
                height: 40,
                backgroundColor: Colors.green,
                borderRadius: 10,
                justifyContent: "center",
                alignItems: "center",
              }}
            >
              <Text style={{ fontSize: 20 }}>🔑</Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text
                style={{ fontSize: 14, fontWeight: "700", color: Colors.green }}
              >
                트레이너 연결하기
              </Text>
              <Text
                style={{ fontSize: 11, color: Colors.textMuted, marginTop: 2 }}
              >
                트레이너 코드를 입력해 연결해요
              </Text>
            </View>
            <Text style={{ fontSize: 16, color: Colors.green }}>›</Text>
          </TouchableOpacity>
        )}

        {/* PT 잔여 */}
        <View
          style={{
            backgroundColor: "#fff",
            borderRadius: 14,
            padding: 16,
            marginBottom: 12,
            borderWidth: 1,
            borderColor: Colors.border,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: 8,
            }}
          >
            <Text style={{ fontSize: 14, color: Colors.textSub }}>잔여 PT</Text>
            <View
              style={{ flexDirection: "row", alignItems: "flex-end", gap: 4 }}
            >
              <Text
                style={{ fontSize: 28, fontWeight: "900", color: Colors.blue }}
              >
                {data?.ptRemaining ?? 0}
              </Text>
              <Text
                style={{
                  fontSize: 14,
                  color: Colors.textMuted,
                  marginBottom: 4,
                }}
              >
                / {data?.ptTotal ?? 0}회
              </Text>
            </View>
          </View>
          <View
            style={{
              backgroundColor: Colors.border,
              borderRadius: 99,
              height: 8,
            }}
          >
            <View
              style={{
                width: `${ptPct}%` as any,
                height: 8,
                borderRadius: 99,
                backgroundColor: Colors.blue,
              }}
            />
          </View>
          {data?.member.ptExpDate && (
            <Text
              style={{ fontSize: 11, color: Colors.textMuted, marginTop: 6 }}
            >
              만료일: {data.member.ptExpDate}
            </Text>
          )}
        </View>

        {/* 이번 주 운동 현황 */}
        <View
          style={{
            backgroundColor: "#fff",
            borderRadius: 14,
            padding: 14,
            marginBottom: 12,
            borderWidth: 1,
            borderColor: Colors.border,
          }}
        >
          <Text
            style={{
              fontSize: 14,
              fontWeight: "700",
              color: Colors.textSub,
              marginBottom: 12,
            }}
          >
            이번 주 운동 현황
          </Text>
          <View
            style={{ flexDirection: "row", justifyContent: "space-between" }}
          >
            {getWeekDates(0).map((d, i) => {
              const key = toDateKey(d);
              const hasLog = weekWorkoutDates.has(key);
              const isToday = key === toDateKey(new Date());
              return (
                <View key={key} style={{ alignItems: "center", gap: 6 }}>
                  <Text
                    style={{
                      fontSize: 11,
                      color: isToday ? Colors.green : Colors.textMuted,
                      fontWeight: isToday ? "800" : "400",
                    }}
                  >
                    {["월", "화", "수", "목", "금", "토", "일"][i]}
                  </Text>
                  <View
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: 10,
                      backgroundColor: hasLog
                        ? Colors.green
                        : isToday
                          ? Colors.greenLight
                          : Colors.border + "55",
                      borderWidth: isToday && !hasLog ? 1.5 : 0,
                      borderColor: Colors.green + "88",
                      justifyContent: "center",
                      alignItems: "center",
                    }}
                  >
                    {hasLog ? (
                      <Text style={{ fontSize: 14 }}>💪</Text>
                    ) : (
                      <Text
                        style={{
                          fontSize: 11,
                          fontWeight: "700",
                          color: isToday ? Colors.green : Colors.textMuted,
                        }}
                      >
                        {d.getDate()}
                      </Text>
                    )}
                  </View>
                </View>
              );
            })}
          </View>
          <Text
            style={{
              fontSize: 11,
              color: Colors.textMuted,
              marginTop: 10,
              textAlign: "center",
            }}
          >
            {weekWorkoutDates.size === 0
              ? "이번 주 첫 운동을 기록해보세요 💪"
              : `이번 주 ${weekWorkoutDates.size}일 운동했어요 ${weekWorkoutDates.size >= 3 ? "🔥" : ""}`}
          </Text>
        </View>

        {/* 이번 주 내 수업 */}
        <View
          style={{
            backgroundColor: "#fff",
            borderRadius: 14,
            padding: 14,
            marginBottom: 12,
            borderWidth: 1,
            borderColor: Colors.border,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: activeThisWeek.length > 0 ? 10 : 0,
            }}
          >
            <Text
              style={{ fontSize: 14, fontWeight: "700", color: Colors.textSub }}
            >
              확정된 수업
            </Text>
            {activeThisWeek.length > 0 && (
              <Text
                style={{ fontSize: 11, color: Colors.blue, fontWeight: "600" }}
              >
                {activeThisWeek.length}개
              </Text>
            )}
          </View>
          {activeThisWeek.length === 0 ? (
            <Text
              style={{ fontSize: 13, color: Colors.textMuted, marginTop: 4 }}
            >
              확정된 수업이 없어요
            </Text>
          ) : (
            activeThisWeek.map((s) => (
              <View
                key={`${s.scheduleId}-${s.date}-${s.startTime}`}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  paddingVertical: 6,
                  paddingHorizontal: 10,
                  marginBottom: 5,
                  backgroundColor: Colors.blueBg,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: Colors.blue + "28",
                  gap: 8,
                }}
              >
                <View
                  style={{
                    width: 5,
                    height: 5,
                    borderRadius: 3,
                    backgroundColor: Colors.blue,
                  }}
                />
                <Text
                  style={{
                    fontSize: 13,
                    fontWeight: "600",
                    color: Colors.text,
                    flex: 1,
                  }}
                >
                  {s.date.slice(5)}
                </Text>
                <Text
                  style={{
                    fontSize: 13,
                    color: Colors.blue,
                    fontWeight: "700",
                  }}
                >
                  {formatTime(s.startTime)}
                </Text>
              </View>
            ))
          )}
        </View>

            {/* 챌린지 — 컴팩트 */}
            {missions.length > 0 && <View
              style={{
                backgroundColor: "#fff7ed",
                borderRadius: 12,
                paddingVertical: 10,
                paddingHorizontal: 14,
                borderWidth: 1,
                borderColor: "#f9731633",
                marginBottom: 10,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  marginBottom: 8,
                }}
              >
                <Text
                  style={{ fontSize: 13, fontWeight: "700", color: "#f97316" }}
                >
                  챌린지
                </Text>
                {missions.length > 0 && (
                  <Text
                    style={{
                      fontSize: 11,
                      color: "#f9731699",
                      marginLeft: "auto",
                    }}
                  >
                    {missions.filter((m) => m.isDone).length}/{missions.length}{" "}
                    완료
                  </Text>
                )}
              </View>
              {(
                missions.map((m) => (
                  <View
                    key={m.id}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 8,
                      paddingVertical: 7,
                      borderBottomWidth: 1,
                      borderBottomColor: "#f9731618",
                    }}
                  >
                    <View
                      style={{
                        width: 18,
                        height: 18,
                        borderRadius: 9,
                        backgroundColor: m.isDone ? "#f97316" : "transparent",
                        borderWidth: 1.5,
                        borderColor: "#f97316",
                        justifyContent: "center",
                        alignItems: "center",
                      }}
                    >
                      {m.isDone && (
                        <Text
                          style={{
                            fontSize: 10,
                            color: "#fff",
                            fontWeight: "700",
                          }}
                        >
                          ✓
                        </Text>
                      )}
                    </View>
                    <Text
                      style={{
                        flex: 1,
                        fontSize: 13,
                        color: m.isDone ? "#f9731688" : "#1c1c1e",
                        textDecorationLine: m.isDone ? "line-through" : "none",
                        fontWeight: "500",
                      }}
                    >
                      {m.content}
                    </Text>
                    {!m.isDone && (
                      <TouchableOpacity
                        onPress={() => toggleMission(m.id)}
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 4,
                          backgroundColor: "#f97316",
                          borderRadius: 6,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 11,
                            color: "#fff",
                            fontWeight: "700",
                          }}
                        >
                          완료
                        </Text>
                      </TouchableOpacity>
                    )}
                  </View>
                ))
              )}
              {missions.length > 0 && missions.every((m) => m.isDone) && (
                <Text
                  style={{
                    fontSize: 12,
                    color: "#f97316",
                    textAlign: "center",
                    marginTop: 8,
                    fontWeight: "700",
                  }}
                >
                  모두 완료! 🎉
                </Text>
              )}
            </View>}

        {/* 트레이너 피드백 (식단 + 운동 통합) */}
        {(() => {
          const items: { kind: string; date: string; content: string; route: string }[] = [
            latestFeedback && { kind: "식단", date: latestFeedback.date, content: latestFeedback.content, route: "/(tabs)/member/diet" },
            latestWorkoutFeedback && { kind: "운동", date: latestWorkoutFeedback.date, content: latestWorkoutFeedback.content, route: "/(tabs)/member/workout" },
          ]
            .filter(Boolean)
            .sort((a: any, b: any) => String(b.date).localeCompare(String(a.date))) as any;
          return (
            <View
              style={{
                backgroundColor: "#fff",
                borderRadius: 14,
                padding: 14,
                marginBottom: 12,
                borderWidth: 1,
                borderColor: Colors.border,
              }}
            >
              <Text style={{ fontSize: 14, fontWeight: "700", color: Colors.textSub, marginBottom: 4 }}>
                트레이너 피드백
              </Text>
              {items.length === 0 ? (
                <View style={{ alignItems: "center", paddingVertical: 28 }}>
                  <Text style={{ fontSize: 14, fontWeight: "700", color: Colors.text, marginBottom: 4 }}>
                    아직 피드백이 없어요
                  </Text>
                  <Text style={{ fontSize: 12, color: Colors.textMuted }}>
                    식단·운동 피드백이 생기면 여기에 모여요
                  </Text>
                </View>
              ) : (
                items.map((it, i) => (
                  <TouchableOpacity
                    key={it.kind}
                    onPress={() => router.push(it.route as any)}
                    style={{
                      paddingTop: 12,
                      paddingBottom: i < items.length - 1 ? 12 : 2,
                      borderBottomWidth: i < items.length - 1 ? 1 : 0,
                      borderBottomColor: Colors.border,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", marginBottom: 6, gap: 6 }}>
                      <View
                        style={{
                          backgroundColor: it.kind === "식단" ? "#FEF3C7" : Colors.blueBg,
                          borderRadius: 6,
                          paddingHorizontal: 7,
                          paddingVertical: 2,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 11,
                            fontWeight: "700",
                            color: it.kind === "식단" ? "#B45309" : Colors.blue,
                          }}
                        >
                          {it.kind}
                        </Text>
                      </View>
                      <Text style={{ fontSize: 11, color: Colors.textMuted }}>{it.date}</Text>
                      <Text style={{ fontSize: 16, color: Colors.textPlaceholder, marginLeft: "auto" }}>›</Text>
                    </View>
                    <Text style={{ fontSize: 13, color: Colors.text, lineHeight: 20 }} numberOfLines={3}>
                      {it.content}
                    </Text>
                  </TouchableOpacity>
                ))
              )}
            </View>
          );
        })()}
      </ScrollView>

      {/* 공지사항 오른쪽 슬라이드 패널 */}
      {noticePanel && (
        <Animated.View
          style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0, zIndex: 998, transform: [{ translateX: noticeSlide }] }}
        >
          <View style={{ flex: 1, backgroundColor: "#FFFFFF", paddingTop: insets.top }}>
            <View
              style={{
                height: 52,
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 4,
                borderBottomWidth: 1,
                borderBottomColor: "#E8EBF0",
              }}
            >
              <TouchableOpacity
                onPress={closeNoticePanel}
                style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
              >
                <Text style={{ fontSize: 28, color: Colors.green, lineHeight: 32 }}>‹</Text>
              </TouchableOpacity>
              <Text style={{ fontSize: 19, fontWeight: "700", letterSpacing: -0.4, color: Colors.text }}>공지사항</Text>
            </View>
            <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
              {noticesLoading ? (
                <ActivityIndicator color={Colors.green} style={{ marginTop: 40 }} />
              ) : notices.length === 0 ? (
                <View style={{ alignItems: "center", paddingTop: 60 }}>
                  <Text style={{ fontSize: 32, marginBottom: 12 }}>📢</Text>
                  <Text style={{ fontSize: 15, color: Colors.textMuted }}>아직 공지사항이 없어요</Text>
                </View>
              ) : (
                notices.map((n) => (
                  <View
                    key={n.id}
                    style={{
                      backgroundColor: "#FFFBEB",
                      borderRadius: 14,
                      padding: 14,
                      marginBottom: 12,
                      borderWidth: 1,
                      borderColor: "#FDE68A",
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 8 }}>
                      {n.broadcast ? (
                        <View style={{ backgroundColor: Colors.green + "20", borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 }}>
                          <Text style={{ fontSize: 11, color: Colors.green, fontWeight: "700" }}>전체 공지</Text>
                        </View>
                      ) : (
                        <Text style={{ fontSize: 11, fontWeight: "700", color: "#B45309" }}>📢 공지</Text>
                      )}
                      <Text style={{ fontSize: 11, color: Colors.textPlaceholder }}>{n.createdAt}</Text>
                    </View>
                    <Text style={{ fontSize: 14, color: Colors.text, lineHeight: 22 }}>{n.content}</Text>
                  </View>
                ))
              )}
            </ScrollView>
          </View>
        </Animated.View>
      )}

      {/* 트레이너 코드 입력 모달 */}
      <Modal visible={showTrainerConnect} animationType="slide" transparent>
        <KeyboardAvoidingView
          style={{
            flex: 1,
            backgroundColor: "rgba(0,0,0,0.4)",
            justifyContent: "flex-end",
          }}
          behavior={Platform.OS === "ios" ? "padding" : "height"}
        >
          <View
            style={{
              backgroundColor: "#fff",
              borderTopLeftRadius: 24,
              borderTopRightRadius: 24,
              padding: 24,
              paddingBottom: 40,
            }}
          >
            <View
              style={{
                width: 40,
                height: 4,
                backgroundColor: Colors.border,
                borderRadius: 99,
                alignSelf: "center",
                marginBottom: 20,
              }}
            />
            <Text
              style={{
                fontSize: 20,
                fontWeight: "800",
                color: Colors.text,
                marginBottom: 6,
              }}
            >
              트레이너 연결
            </Text>
            <Text
              style={{
                fontSize: 13,
                color: Colors.textMuted,
                marginBottom: 20,
              }}
            >
              트레이너에게 받은 6자리 코드를 입력해주세요
            </Text>
            <Text
              style={{
                fontSize: 13,
                fontWeight: "600",
                color: Colors.textSub,
                marginBottom: 8,
              }}
            >
              트레이너 코드
            </Text>
            <TextInput
              value={trainerCode}
              onChangeText={(v) => setTrainerCode(v.toUpperCase())}
              placeholder="예: A1B2C3"
              placeholderTextColor={Colors.textPlaceholder}
              autoCapitalize="characters"
              maxLength={6}
              style={{
                backgroundColor: "#fff",
                borderWidth: 2,
                borderColor:
                  trainerCode.length === 6 ? Colors.green : Colors.border,
                borderRadius: 12,
                padding: 16,
                fontSize: 22,
                fontWeight: "800",
                color: Colors.text,
                textAlign: "center",
                letterSpacing: 6,
                marginBottom: 20,
              }}
            />
            <View style={{ flexDirection: "row", gap: 10 }}>
              <TouchableOpacity
                onPress={() => {
                  setShowTrainerConnect(false);
                  setTrainerCode("");
                }}
                style={{
                  flex: 1,
                  borderWidth: 1,
                  borderColor: Colors.border,
                  borderRadius: 12,
                  padding: 14,
                  alignItems: "center",
                }}
              >
                <Text style={{ fontSize: 14, color: Colors.textSub }}>
                  취소
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={connectTrainer}
                disabled={connecting || trainerCode.length < 4}
                style={{
                  flex: 2,
                  backgroundColor:
                    trainerCode.length >= 4 ? Colors.green : Colors.border,
                  borderRadius: 12,
                  padding: 14,
                  alignItems: "center",
                }}
              >
                <Text
                  style={{
                    fontSize: 14,
                    fontWeight: "700",
                    color: trainerCode.length >= 4 ? "#fff" : Colors.textMuted,
                  }}
                >
                  {connecting ? "연결 중..." : "연결하기"}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* 이벤트 팝업 */}
      <Modal
        visible={eventPopupVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setEventPopupVisible(false)}
      >
        <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.55)", justifyContent: "center", alignItems: "center", paddingHorizontal: 24 }}>
          <View style={{ width: Dimensions.get("window").width * 0.82, borderRadius: 16, overflow: "hidden", backgroundColor: "#fff" }}>
            <Image
              source={require("../../../assets/images/event_starbucks.png")}
              style={{ width: "100%", height: Dimensions.get("window").height * 0.62 }}
              resizeMode="contain"
            />
            <View style={{ flexDirection: "row", borderTopWidth: 1, borderTopColor: "#E5E7EB" }}>
              <TouchableOpacity
                onPress={async () => {
                  const today = new Date().toISOString().slice(0, 10);
                  await AsyncStorage.setItem("event_popup_dismissed", today);
                  setEventPopupVisible(false);
                }}
                style={{ flex: 1, paddingVertical: 14, alignItems: "center", borderRightWidth: 1, borderRightColor: "#E5E7EB" }}
              >
                <Text style={{ fontSize: 14, color: Colors.textMuted, fontWeight: "600" }}>오늘 그만 보기</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => setEventPopupVisible(false)}
                style={{ flex: 1, paddingVertical: 14, alignItems: "center" }}
              >
                <Text style={{ fontSize: 14, color: Colors.text, fontWeight: "700" }}>닫기</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}
