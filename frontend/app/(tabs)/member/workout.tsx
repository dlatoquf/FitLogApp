import AsyncStorage from "@react-native-async-storage/async-storage";
import LogDateField from "../../../components/LogDateField";
import CommentSection from "../../../components/CommentSection";
import OuwanCard from "../../../components/OuwanCard";
import { useFocusEffect } from "@react-navigation/native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { ResizeMode, Video } from "expo-av";
import * as FileSystem from "expo-file-system/legacy";
import * as MediaLibrary from "expo-media-library";
import * as VideoThumbnails from "expo-video-thumbnails";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Animated,
  Dimensions,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { KeyboardAwareScrollView } from "react-native-keyboard-aware-scroll-view";
import { Colors } from "../../../constants/Colors";
import { useFromNotification } from "../../../hooks/useFromNotification";
import { ANALYTICS_URL, API_URL } from "../../../constants/api";

const SCREEN_W = Dimensions.get("window").width;
const SCREEN_H = Dimensions.get("window").height;

const DAYS = ["월", "화", "수", "목", "금", "토", "일"];

function getMonthInfo(offset = 0) {
  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
  const lead = (first.getDay() + 6) % 7;
  const cells: (Date | null)[] = Array.from({ length: lead }, () => null);
  for (let d = 1; d <= last.getDate(); d++) {
    cells.push(new Date(first.getFullYear(), first.getMonth(), d));
  }
  while (cells.length % 7 !== 0) cells.push(null);
  const rangeFrom = new Date(first);
  rangeFrom.setDate(first.getDate() - lead);
  const rangeTo = new Date(last);
  rangeTo.setDate(last.getDate() + (6 - ((last.getDay() + 6) % 7)));
  return { first, last, cells, rangeFrom, rangeTo };
}

function toDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

interface MediaItem {
  id: number;
  url: string;
  publicId: string;
  mediaType: "IMAGE" | "VIDEO";
}

interface WorkoutLog {
  workoutId?: number;
  date: string;
  workoutType: string;
  conditionScore?: number;
  memo?: string;
  painPoints?: string;
  feedback?: string;
  exercises: {
    name: string;
    memo?: string;
    sets: { setId?: number; weight: any; reps: any; rpe?: any }[];
  }[];
  mediaList?: MediaItem[];
}

function VideoThumb({ url, size }: { url: string; size: number }) {
  const [thumb, setThumb] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    VideoThumbnails.getThumbnailAsync(url, { time: 0 })
      .then((r) => { if (!cancelled) setThumb(r.uri); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [url]);
  return (
    <View style={{ width: size, height: size, backgroundColor: "#E5E7EB", alignItems: "center", justifyContent: "center" }}>
      {thumb ? (
        <Image source={{ uri: thumb }} style={{ width: size, height: size }} resizeMode="cover" />
      ) : (
        <ActivityIndicator size="small" color="#9CA3AF" />
      )}
      <View style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0, alignItems: "center", justifyContent: "center" }}>
        <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: "rgba(0,0,0,0.4)", alignItems: "center", justifyContent: "center" }}>
          <Text style={{ fontSize: 12, color: "#fff" }}>▶</Text>
        </View>
      </View>
    </View>
  );
}

export default function WorkoutScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { date: dateParam, from: fromParam } = useLocalSearchParams<{ date?: string; from?: string }>();
  const { fromNotif: fromNotifications, freshDate, wantsEnd } = useFromNotification();
  useEffect(() => {
    if (!fromNotifications || !wantsEnd.current) return;
    wantsEnd.current = false;
    const go = () => mainScrollRef.current?.scrollToEnd?.(true);
    const t = setTimeout(go, 350);
    const t2 = setTimeout(go, 800);
    return () => { clearTimeout(t); clearTimeout(t2); };
  }, [fromNotifications]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const today = toDateKey(new Date());
  const [selectedDate, setSelectedDate] = useState(today);
  const [monthOffset, setMonthOffset] = useState(0);
  const [calExpanded, setCalExpanded] = useState(false);

  useEffect(() => {
    if (dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
      setSelectedDate(dateParam);
      const d = new Date(dateParam);
      const nowD = new Date();
      setMonthOffset(
        (d.getFullYear() - nowD.getFullYear()) * 12 + (d.getMonth() - nowD.getMonth()),
      );
    }
  }, [dateParam]);
  const [workoutLogs, setWorkoutLogs] = useState<WorkoutLog[]>([]);
  const [showAddModal, setShowAddModal] = useState(false);
  const [addPanelMounted, setAddPanelMounted] = useState(false);
  const [historyOpenKeys, setHistoryOpenKeys] = useState<Record<string, boolean>>({});
  const [historyClosedMonths, setHistoryClosedMonths] = useState<Record<string, boolean>>({});
  const addSlide = useRef(new Animated.Value(SCREEN_W)).current;
  useEffect(() => {
    if (showAddModal) {
      addSlide.setValue(SCREEN_W);
      setAddPanelMounted(true);
      Animated.timing(addSlide, { toValue: 0, duration: 280, useNativeDriver: true }).start();
    } else if (addPanelMounted) {
      Animated.timing(addSlide, { toValue: SCREEN_W, duration: 240, useNativeDriver: true }).start(() => setAddPanelMounted(false));
    }
  }, [showAddModal]);
  const [ouwanVisible, setOuwanVisible] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editingWorkoutId, setEditingWorkoutId] = useState<number | null>(null);
  // 작성/수정 중인 일지 날짜 (null이면 달력에서 선택한 날짜)
  const [formDate, setFormDate] = useState<string | null>(null);
  const [exercises, setExercises] = useState<
    {
      name: string;
      sets: { weight: string; reps: string }[];
      memo: string;
      isCardio?: boolean;
    }[]
  >([{ name: "", sets: [{ weight: "", reps: "" }], memo: "", isCardio: false }]);
  const [personalBodyParts, setPersonalBodyParts] = useState<string[]>([]);
  const [personalCondition, setPersonalCondition] = useState<number | null>(
    null,
  );

  const [mediaGallery, setMediaGallery] = useState<MediaItem[]>([]);
  const [mediaGalleryIndex, setMediaGalleryIndex] = useState(0);
  const [selectedMedia, setSelectedMedia] = useState<MediaItem | null>(null);
  const [missions, setMissions] = useState<{
    id: number;
    content: string;
    status: string;
    workoutLogId: number | null;
  }[]>([]);
  const [expandedExerciseMediaKeys, setExpandedExerciseMediaKeys] = useState<{
    [key: string]: boolean;
  }>({});

  const getExerciseMediaList = (exercise: any) => {
    const list = exercise?.mediaList ?? exercise?.medias ?? [];
    const items = list.length > 0 ? list : (exercise?.media ? [exercise.media] : []);
    return items
      .filter(Boolean)
      .map((m: any) => ({
        id: m.id,
        url: m.url ?? m.mediaUrl ?? m.secureUrl,
        publicId: m.publicId,
        mediaType: m.mediaType ?? m.type ?? "IMAGE",
      }))
      .filter((m: any) => !!m.url);
  };

  const getExerciseMediaKey = (log: any, exercise: any, exIdx: number) =>
    `${log.workoutId ?? log.id ?? "log"}-${exercise.name ?? "exercise"}-${exIdx}`;

  const getExerciseMediaToggleLabel = (mediaList: any[], isOpen: boolean) => {
    const hasImage = mediaList.some((m) => String(m.mediaType).toUpperCase() !== "VIDEO");
    const hasVideo = mediaList.some((m) => String(m.mediaType).toUpperCase() === "VIDEO");
    const label = hasImage && hasVideo ? "사진/영상" : hasVideo ? "영상" : "사진";
    return `${label} ${isOpen ? "접기" : "보기"}`;
  };
  const [mediaSaving, setMediaSaving] = useState(false);

  // ── 전체보기 슬라이드 패널 ──
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const historySlideAnim = useRef(new Animated.Value(SCREEN_W)).current;
  const openHistoryPanel = () => {
    historySlideAnim.setValue(SCREEN_W);
    setShowHistoryModal(true);
    Animated.timing(historySlideAnim, { toValue: 0, duration: 280, useNativeDriver: true }).start();
  };
  const closeHistoryPanel = () => {
    Animated.timing(historySlideAnim, { toValue: SCREEN_W, duration: 240, useNativeDriver: true }).start(() => setShowHistoryModal(false));
  };
  const [memberMoreDropdownVisible, setMemberMoreDropdownVisible] = useState(false);
  const [myName, setMyName] = useState("");
  const menuSlideAnim = useRef(new Animated.Value(SCREEN_W)).current;
  const openMenuPanel = () => {
    if (!myName) fetchMemberInfo();
    menuSlideAnim.setValue(SCREEN_W);
    setMemberMoreDropdownVisible(true);
    Animated.timing(menuSlideAnim, { toValue: 0, duration: 280, useNativeDriver: true }).start();
  };
  const closeMenuPanel = () => {
    Animated.timing(menuSlideAnim, { toValue: SCREEN_W, duration: 240, useNativeDriver: true }).start(() => setMemberMoreDropdownVisible(false));
  };
  const [showMemberMediaGallery, setShowMemberMediaGallery] = useState(false);
  const mediaSlideAnim = useRef(new Animated.Value(SCREEN_W)).current;
  const openMediaPanel = () => {
    mediaSlideAnim.setValue(SCREEN_W);
    setShowMemberMediaGallery(true);
    Animated.timing(mediaSlideAnim, { toValue: 0, duration: 280, useNativeDriver: true }).start();
    ensureAllLogs();
  };
  const closeMediaPanel = () => {
    Animated.timing(mediaSlideAnim, { toValue: SCREEN_W, duration: 240, useNativeDriver: true }).start(() => setShowMemberMediaGallery(false));
  };
  // "date" = 날짜별, "exercise" = 운동별, "pt" = PT, "personal" = 개인운동
  const [historyTab, setHistoryTab] = useState<"date" | "exercise" | "pt" | "personal">("date");
  const [memberId, setMemberId] = useState<number | null>(null);
  // 날짜별 - 입력한 날짜
  const [historyDateInput, setHistoryDateInput] = useState("");
  // 날짜별 - 해당 날짜 로그 결과
  const [historyDateLogs, setHistoryDateLogs] = useState<WorkoutLog[]>([]);
  const [historyDateLoading, setHistoryDateLoading] = useState(false);
  // 날짜별 - PT/개인 필터 ("ALL" | "PT" | "PERSONAL")
  const [historyDateFilter, setHistoryDateFilter] = useState<
    "ALL" | "PT" | "PERSONAL"
  >("ALL");
  // 운동별 - 전체 운동 이름 목록 (이름 + 기록 횟수)
  const [historyExerciseList, setHistoryExerciseList] = useState<
    { name: string; count: number }[]
  >([]);
  // 운동별 - 검색어
  const [historyExerciseSearch, setHistoryExerciseSearch] = useState("");
  // 운동별 - 드롭다운 열림 여부
  const [historyExDropOpen, setHistoryExDropOpen] = useState(false);
  const [historyExSelectorH, setHistoryExSelectorH] = useState(46);
  // 운동별 - 선택한 운동 이름
  const [historySelectedExercise, setHistorySelectedExercise] = useState<
    string | null
  >(null);
  // 운동별 - 선택 운동의 날짜별 기록
  const [historyExerciseLogs, setHistoryExerciseLogs] = useState<
    {
      date: string;
      sets: { weight: string; reps: string }[];
      workoutType: string;
    }[]
  >([]);
  const [historyAllLogs, setHistoryAllLogs] = useState<any[]>([]);
  // 클로저 문제 방지용 ref
  const historyAllLogsRef = useRef<any[]>([]);
  const mainScrollRef = useRef<any>(null);
  // 최근 운동일 목록 (날짜별 탭 빠른 선택용)
  const [historyRecentDates, setHistoryRecentDates] = useState<string[]>([]);

  const saveMediaToDevice = async (url: string) => {
    setMediaSaving(true);
    try {
      const { status } = await MediaLibrary.requestPermissionsAsync();
      if (status !== "granted") {
        Alert.alert("권한 필요", "갤러리 저장 권한이 필요해요.");
        return;
      }
      const filename = url.split("/").pop()?.split("?")[0] ?? "fitlog_media";
      const fileUri = FileSystem.documentDirectory + filename;
      const { uri } = await FileSystem.downloadAsync(url, fileUri);
      await MediaLibrary.saveToLibraryAsync(uri);
      Alert.alert("저장 완료", "갤러리에 저장됐어요!");
    } catch (e: any) {
      Alert.alert("저장 실패", e?.message ?? String(e));
    } finally {
      setMediaSaving(false);
    }
  };

  // raw API 응답 → WorkoutLog 형식으로 정규화
  const normalizeLog = (l: any) => ({
    workoutId: l.workoutId ?? l.workout_id ?? l.id,
    date: String(l.date ?? l.logDate ?? l.log_date ?? "").slice(0, 10),
    workoutType: l.workoutType ?? l.workout_type ?? "PERSONAL",
    conditionScore: l.conditionScore ?? l.condition_score ?? null,
    memo: l.memo ?? null,
    painPoints: l.painPoints ?? l.pain_points ?? null,
    feedback: l.feedback ?? null,
    exercises: l.exercises ?? l.sets ?? l.workoutSets ?? [],
    mediaList: l.mediaList ?? [],
  });

  const ensureAllLogs = async () => {
    try {
      let rawLogs = allLogsCache.current;
      if (rawLogs.length === 0) {
        const jwt = await AsyncStorage.getItem("jwt");
        const res = await fetch(
          `${API_URL}/api/fitlog/me?from=2000-01-01&to=${toDateKey(new Date())}`,
          { headers: { Authorization: `Bearer ${jwt}` } },
        );
        if (res.ok) {
          rawLogs = await res.json();
          allLogsCache.current = rawLogs;
        }
      }
      const normalized = rawLogs.map(normalizeLog);
      historyAllLogsRef.current = normalized;
      setHistoryAllLogs(normalized);
    } catch (e) {
      console.log("전체 기록 로드 오류:", e);
    }
  };

  const renderMediaGrid = (logs: any[], onOpen: (item: { url: string; mediaType: string }) => void) => {
    type MediaEntry = { url: string; mediaType: string; takenAt: string };
    const allMedia: MediaEntry[] = [];
    logs.forEach((log: any) => {
      const date = String(log.date ?? log.logDate ?? "").slice(0, 10);
      const push = (m: any) => {
        if (!m?.url) return;
        allMedia.push({
          url: m.url,
          mediaType: m.mediaType ?? (String(m.url).toLowerCase().includes("video") ? "VIDEO" : "IMAGE"),
          takenAt: date,
        });
      };
      (log.mediaList ?? []).forEach(push);
      (log.exercises ?? []).forEach((ex: any) => {
        const exMedia = ex.mediaList ?? [];
        if (exMedia.length > 0) exMedia.forEach(push);
        else if (ex.media) push(ex.media);
      });
    });
    allMedia.sort((a, b) => b.takenAt.localeCompare(a.takenAt));
    if (allMedia.length === 0) {
      return (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <Text style={{ fontSize: 36, marginBottom: 12 }}>📸</Text>
          <Text style={{ fontSize: 15, color: "#6B7280" }}>등록된 사진·영상이 없어요</Text>
        </View>
      );
    }
    const dayGroups: { date: string; label: string; items: MediaEntry[] }[] = [];
    allMedia.forEach((m) => {
      const [y, mo, d] = m.takenAt.split("-");
      const label = `${y}년 ${Number(mo)}월 ${Number(d)}일`;
      const last = dayGroups[dayGroups.length - 1];
      if (!last || last.date !== m.takenAt) dayGroups.push({ date: m.takenAt, label, items: [m] });
      else last.items.push(m);
    });
    const ITEM_SIZE = (SCREEN_W - 4) / 3;
    return (
      <ScrollView style={{ flex: 1 }}>
        {dayGroups.map((g) => (
          <View key={g.date}>
            <Text
              style={{
                fontSize: 12,
                fontWeight: "600",
                color: "#9CA3AF",
                paddingHorizontal: 14,
                paddingTop: 18,
                paddingBottom: 8,
                letterSpacing: 0.3,
              }}
            >
              {g.label}
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 2 }}>
              {g.items.map((item, idx) => (
                <TouchableOpacity
                  key={idx}
                  onPress={() => onOpen(item)}
                  style={{
                    width: ITEM_SIZE,
                    height: ITEM_SIZE,
                    backgroundColor: item.mediaType === "VIDEO" ? "#E3F2EA" : "#E6EEFC",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  {item.mediaType === "IMAGE" ? (
                    <Image source={{ uri: item.url }} style={{ width: ITEM_SIZE, height: ITEM_SIZE }} resizeMode="cover" />
                  ) : (
                    <VideoThumb url={item.url} size={ITEM_SIZE} />
                  )}
                </TouchableOpacity>
              ))}
            </View>
          </View>
        ))}
      </ScrollView>
    );
  };

  // ── 전체보기 모달 열기: 전체 로그 로드 + 운동 이름 목록 추출 ──
  const openHistoryModal = async () => {
    openHistoryPanel();
    setHistoryTab("date");
    setHistoryDateInput("");
    setHistoryDateLogs([]);
    setHistoryDateFilter("ALL");
    setHistoryExerciseSearch("");
    setHistoryExDropOpen(false);
    setHistorySelectedExercise(null);
    setHistoryExerciseLogs([]);

    try {
      let rawLogs = allLogsCache.current;
      const jwt = await AsyncStorage.getItem("jwt");

      if (rawLogs.length === 0) {
        const res = await fetch(
          `${API_URL}/api/fitlog/me?from=2000-01-01&to=${toDateKey(new Date())}`,
          { headers: { Authorization: `Bearer ${jwt}` } },
        );
        if (res.ok) {
          rawLogs = await res.json();
          allLogsCache.current = rawLogs;
        }
      }

      // raw 데이터 정규화 후 state + ref 모두 업데이트
      const normalized = rawLogs.map(normalizeLog);
      historyAllLogsRef.current = normalized;
      setHistoryAllLogs(normalized);

      // 최근 운동일 최대 10개 (중복 제거, 최신순)
      const allDates = [...normalized, ...workoutLogs]
        .map((l: any) => l.date)
        .filter(Boolean);
      const uniqueDates = Array.from(new Set(allDates))
        .sort((a, b) => b.localeCompare(a))
        .slice(0, 10);
      setHistoryRecentDates(uniqueDates);

      // 운동 이름별 기록 횟수 집계 (날짜 중복 제거)
      const allSources = [...normalized, ...workoutLogs];
      // 이름 → 날짜 Set 맵
      const nameCountMap = new Map<string, Set<string>>();
      allSources.forEach((log: any) => {
        (log.exercises ?? []).forEach((ex: any) => {
          const n = String(ex.name ?? "").trim();
          if (!n) return;
          if (!nameCountMap.has(n)) nameCountMap.set(n, new Set());
          nameCountMap.get(n)!.add(log.date);
        });
      });
      // 횟수 많은 순으로 정렬
      const exerciseList = Array.from(nameCountMap.entries())
        .map(([name, dates]) => ({ name, count: dates.size }))
        .sort((a, b) => b.count - a.count);
      setHistoryExerciseList(exerciseList);
    } catch (e) {
      console.log("전체보기 로드 오류:", e);
    }
  };

  const [trainerPlan, setTrainerPlan] = useState<string | null>(null);

  // ── member 정보(id, trainerPlan) 캐시 fetch ──
  const fetchMemberInfo = async () => {
    try {
      const jwt = await AsyncStorage.getItem("jwt");
      const res = await fetch(`${API_URL}/api/member/home`, {
        headers: { Authorization: `Bearer ${jwt}` },
      });
      if (res.ok) {
        const d = await res.json();
        if (d?.member?.id) setMemberId(d.member.id);
        if (d?.member?.trainerPlan) setTrainerPlan(d.member.trainerPlan);
        if (d?.member?.name) setMyName(d.member.name);
      }
    } catch {}
  };


  // ── 날짜별 검색 (ref 사용 → 클로저 문제 없음) ──
  const searchByDate = (dateStr: string) => {
    if (!dateStr || dateStr.length < 10) return;
    setHistoryDateLoading(true);
    // ref의 정규화된 데이터 + 현재 주간 데이터 합치기
    const allSources = [...historyAllLogsRef.current, ...workoutLogs];
    const result = allSources.filter((l: any) => l.date === dateStr);
    // workoutId 기준 중복 제거
    const seen = new Set<any>();
    const unique = result.filter((l: any) => {
      const key = l.workoutId ?? l.date + l.workoutType;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    setHistoryDateLogs(unique as WorkoutLog[]);
    setHistoryDateLoading(false);
  };

  // ── 운동별 기록 조회 (ref 사용) ──
  const selectExerciseHistory = (name: string) => {
    setHistorySelectedExercise(name);
    const allSources = [...historyAllLogsRef.current, ...workoutLogs];
    const logs: {
      date: string;
      sets: { weight: string; reps: string }[];
      workoutType: string;
    }[] = [];
    allSources.forEach((l: any) => {
      const exercises = l.exercises ?? [];
      const match = exercises.find(
        (ex: any) => String(ex.name ?? "").trim() === name && !String(ex.memo ?? "").startsWith("##CARDIO##"),
      );
      if (match) {
        logs.push({
          date: l.date,
          sets: match.sets ?? [],
          workoutType: l.workoutType ?? "PERSONAL",
          feedback: l.feedback ?? null,
        });
      }
    });
    // 날짜 최신순, 중복 제거
    const seen = new Set<string>();
    const unique = logs.filter((l) => {
      if (seen.has(l.date)) return false;
      seen.add(l.date);
      return true;
    });
    unique.sort((a, b) => b.date.localeCompare(a.date));
    setHistoryExerciseLogs(unique);
  };


  const prevMonthOffset = useRef(monthOffset);

  const monthInfo = getMonthInfo(monthOffset);
  const selDateObj = new Date(`${selectedDate}T00:00:00`);
  const weekMonday = new Date(selDateObj);
  weekMonday.setDate(selDateObj.getDate() - ((selDateObj.getDay() + 6) % 7));
  const weekDays = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(weekMonday);
    d.setDate(weekMonday.getDate() + i);
    return d;
  });
  const todayMonday = new Date();
  todayMonday.setHours(0, 0, 0, 0);
  todayMonday.setDate(todayMonday.getDate() - ((todayMonday.getDay() + 6) % 7));
  const canGoNextWeek = weekMonday.getTime() < todayMonday.getTime();
  const shiftWeek = (delta: number) => {
    const d = new Date(selDateObj);
    d.setDate(d.getDate() + delta * 7);
    const nowD = new Date();
    setMonthOffset((d.getFullYear() - nowD.getFullYear()) * 12 + (d.getMonth() - nowD.getMonth()));
    setSelectedDate(toDateKey(d));
  };
  const ptDates = new Set(
    workoutLogs
      .filter((l) => l.workoutType === "PT")
      .map((l) => String(l.date ?? (l as any).logDate).slice(0, 10)),
  );
  const fitDates = new Set(
    workoutLogs
      .filter((l) => l.workoutType === "PERSONAL")
      .map((l) => String(l.date ?? (l as any).logDate).slice(0, 10)),
  );

  const fetchAll = async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);

    try {
      const jwt = await AsyncStorage.getItem("jwt");

      // 운동 로그 안에 PT/PERSONAL이 같이 오므로
      // /api/member/schedule/this-week 별도 호출은 제거해서 중복 조회를 줄임
      await fetchLogs(jwt, monthOffset);
      // 챌린지 fetch
      try {
        const mRes = await fetch(`${API_URL}/api/missions/my`, {
          headers: { Authorization: `Bearer ${jwt}` },
        });
        if (mRes.ok) setMissions(await mRes.json());
      } catch {}
    } catch (e: any) {
      console.log("운동로그 오류:", e?.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  const fetchLogs = async (jwt: string | null, offset: number) => {
    const range = getMonthInfo(offset);
    const from = toDateKey(range.rangeFrom);
    const to = toDateKey(range.rangeTo);
    try {
      const j = jwt ?? (await AsyncStorage.getItem("jwt"));
      const res = await fetch(
        `${API_URL}/api/fitlog/me?from=${from}&to=${to}`,
        {
          headers: { Authorization: `Bearer ${j}` },
        },
      );
      if (res.ok) {
        const raw = await res.json();
        console.log("운동로그 응답:", raw);

        const normalized = raw.map((l: any) => ({
          workoutId: l.workoutId ?? l.workout_id ?? l.id,
          date: String(l.date ?? l.logDate ?? l.log_date).slice(0, 10),
          workoutType: l.workoutType ?? l.workout_type,
          conditionScore: l.conditionScore ?? null,
          memo: l.memo ?? null,
          painPoints: l.painPoints ?? null,
          feedback: l.feedback ?? null,
          exercises: l.exercises ?? l.sets ?? l.workoutSets ?? [],
          mediaList: l.mediaList ?? [],
        }));
        setWorkoutLogs(normalized);
        } else {
        console.log("운동로그 API 실패:", res.status);
        setWorkoutLogs([]);
      }
    } catch (e) {
      console.log("운동로그 fetch 에러:", String(e));
      setWorkoutLogs([]);
    }
  };

  // 이전 기록 상태
  const [suggestions, setSuggestions] = useState<{
    [key: number]: { date: string; sets: any[]; latestMemo?: string; trainerMemo?: string } | null;
  }>({});
  const [nameSelected, setNameSelected] = useState<{ [key: number]: boolean }>(
    {},
  );
  const suggestionRequestRef = useRef<{ [key: number]: string }>({});
  const allLogsCache = useRef<any[]>([]);

  const fetchSuggestion = async (exerciseName: string, idx: number) => {
    const normalizedName = exerciseName.trim().toLowerCase();
    suggestionRequestRef.current[idx] = normalizedName;

    if (!normalizedName) {
      setSuggestions((prev) => ({ ...prev, [idx]: null }));
      return;
    }

    const applySuggestion = (value: { date: string; sets: any[]; latestMemo?: string; trainerMemo?: string } | null) => {
      if (suggestionRequestRef.current[idx] !== normalizedName) return;
      setSuggestions((prev) => ({ ...prev, [idx]: value }));
    };

    const findLatest = (logs: any[]) => {
      return (
        logs
          .map((l: any) => ({
            ...l,
            date: String(l.date ?? l.logDate ?? l.log_date).slice(0, 10),
            exercises: l.exercises ?? l.sets ?? l.workoutSets ?? [],
          }))
          // 오늘 입력 중인 기록은 이전 기록 후보에서 제외
          .filter((l: any) => l.date < selectedDate)
          .filter((l: any) =>
            l.exercises?.some(
              (ex: any) =>
                String(ex.name ?? "")
                  .trim()
                  .toLowerCase() === normalizedName,
            ),
          )
          .sort((a: any, b: any) => b.date.localeCompare(a.date))
      );
    };

    try {
      // 캐시 + 현재 주간 데이터 합쳐서 먼저 찾기
      const combined = [...workoutLogs, ...allLogsCache.current];
      let found = findLatest(combined);

      // 없으면 전체 이력 API 조회 후 캐시 저장
      if (found.length === 0) {
        const jwt = await AsyncStorage.getItem("jwt");
        const res = await fetch(
          `${API_URL}/api/fitlog/me?from=2000-01-01&to=${toDateKey(new Date())}`,
          {
            headers: { Authorization: `Bearer ${jwt}` },
          },
        );

        if (res.ok) {
          const allLogs = await res.json();
          allLogsCache.current = allLogs;
          found = findLatest(allLogs);
        }
      }

      // 세트 값이 실제로 있는 기록을 찾음 (reps=0인 더미 세트만 있는 기록 제외)
      const foundWithSets = found.find((l: any) => {
        const ex = l.exercises.find(
          (e: any) => String(e.name ?? "").trim().toLowerCase() === normalizedName,
        );
        return (ex?.sets ?? []).some((s: any) => Number(s.reps) > 0 || Number(s.weight) > 0);
      });

      if (found.length > 0) {
        // 메모는 가장 최신 기록에서, 세트는 실제 값 있는 기록에서
        const lastEx = found[0].exercises.find(
          (ex: any) =>
            String(ex.name ?? "")
              .trim()
              .toLowerCase() === normalizedName,
        );
        const setsEx = foundWithSets
          ? foundWithSets.exercises.find(
              (ex: any) => String(ex.name ?? "").trim().toLowerCase() === normalizedName,
            )
          : null;
        const latestMemo = lastEx?.memo?.trim() || undefined;

        // PT 기록 중 메모 있는 가장 최신 → 트레이너 메모
        const allCombined = [...workoutLogs, ...allLogsCache.current];
        let trainerMemo: string | undefined;
        for (const log of [...allCombined]
          .filter((l: any) => l.workoutType === "PT")
          .sort((a: any, b: any) =>
            String(b.date ?? b.logDate ?? "").localeCompare(String(a.date ?? a.logDate ?? ""))
          )) {
          const logDate = String(log.date ?? log.logDate ?? "").slice(0, 10);
          if (logDate >= selectedDate) continue;
          const ptEx = (log.exercises ?? []).find(
            (e: any) => String(e.name ?? "").trim().toLowerCase() === normalizedName
          );
          if (ptEx?.memo?.trim()) { trainerMemo = ptEx.memo.trim(); break; }
        }

        applySuggestion({
          date: foundWithSets?.date ?? found[0].date,
          sets: setsEx?.sets ?? [],
          latestMemo,
          trainerMemo,
        });
      } else {
        applySuggestion(null);
      }
    } catch (e) {
      console.log("이전 기록 조회 오류:", e);
      applySuggestion(null);
    }
  };

  const hasUnsavedPersonalData = () =>
    exercises.some(
      (ex) => ex.name.trim() || ex.sets.some((s) => s.weight || s.reps),
    ) || personalBodyParts.length > 0 || personalCondition !== null;

  const resetPersonalForm = (clear = false) => {
    const doClose = () => {
      setShowAddModal(false);
      setEditingWorkoutId(null);
      setFormDate(null);
      if (clear) {
        setExercises([{ name: "", sets: [{ weight: "", reps: "" }], memo: "", isCardio: false }]);
        setSuggestions({});
        setPersonalBodyParts([]);
        setPersonalCondition(null);
      }
    };

    if (!clear && hasUnsavedPersonalData()) {
      Alert.alert(
        "운동 기록이 저장되지 않았어요",
        "저장 버튼을 눌러 저장하거나, 그냥 나가면 입력한 내용이 사라져요.",
        [
          { text: "계속 입력", style: "cancel" },
          {
            text: "나가기",
            style: "destructive",
            onPress: () => {
              setExercises([{ name: "", sets: [{ weight: "", reps: "" }], memo: "", isCardio: false }]);
              setSuggestions({});
              setPersonalBodyParts([]);
              setPersonalCondition(null);
              doClose();
            },
          },
        ],
      );
      return;
    }
    doClose();
  };

  const openPersonalForm = async () => {
    if (showAddModal) {
      resetPersonalForm();
      return;
    }
    Keyboard.dismiss();
    setSaving(false);
    const draftKey = `personal_draft_${selectedDate}`;
    const draft = await AsyncStorage.getItem(draftKey);
    if (draft && !editingWorkoutId) {
      Alert.alert("임시저장된 내용이 있어요", "이어서 작성할까요?", [
        {
          text: "새로 작성",
          style: "destructive",
          onPress: () => {
            AsyncStorage.removeItem(draftKey);
            setShowAddModal(true);
          },
        },
        {
          text: "불러오기",
          onPress: () => {
            try {
              const parsed = JSON.parse(draft);
              if (parsed.exercises) setExercises(parsed.exercises);
              if (parsed.formDate) setFormDate(parsed.formDate);
              if (parsed.personalBodyParts) setPersonalBodyParts(parsed.personalBodyParts);
              if (parsed.personalCondition !== undefined) setPersonalCondition(parsed.personalCondition);
            } catch {}
            setShowAddModal(true);
          },
        },
      ]);
    } else {
      setShowAddModal(true);
    }
  };

  const startEditPersonalLog = (log: any) => {
    setEditingWorkoutId(log.workoutId ?? log.workout_id ?? log.id ?? null);
    setFormDate(String(log.date ?? log.logDate ?? log.log_date ?? "").slice(0, 10) || null);
    setExercises(
      (log.exercises ?? []).map((ex: any) => {
        const rawMemo: string = ex.memo ?? "";
        const isCardio = rawMemo.startsWith("##CARDIO##");
        const cleanMemo = isCardio ? rawMemo.replace("##CARDIO##", "").trim() : rawMemo;
        return {
          name: ex.name ?? "",
          memo: cleanMemo,
          isCardio,
          sets: (ex.sets ?? []).map((s: any) => ({
            weight: s.weight != null ? String(s.weight) : "",
            reps: s.reps != null ? String(s.reps) : "",
          })),
        };
      }),
    );
    setPersonalBodyParts(
      log.painPoints
        ? log.painPoints
            .split(",")
            .map((p: string) => p.trim())
            .filter(Boolean)
        : [],
    );
    setPersonalCondition(log.conditionScore ?? null);
    setShowAddModal(true);
  };

  const savePersonalLog = async () => {
    const valid = exercises.filter((ex) => ex.name.trim());
    if (valid.length === 0) {
      Alert.alert("오류", "운동명을 입력해주세요.");
      return;
    }
    // 유산소: 시간(reps) 필수
    const invalidCardio = valid.find((ex) => ex.isCardio && !ex.sets[0]?.reps);
    if (invalidCardio) {
      Alert.alert("오류", `${invalidCardio.name || "유산소"} 운동의 시간(분)을 입력해주세요.`);
      return;
    }
    setSaving(true);
    try {
      const jwt = await AsyncStorage.getItem("jwt");
      const url = editingWorkoutId
        ? `${API_URL}/api/fitlog/${editingWorkoutId}`
        : `${API_URL}/api/fitlog/personal`;

      const payload = {
        date: formDate ?? selectedDate,
        conditionScore: personalCondition ?? undefined,
        painPoints:
          personalBodyParts.length > 0
            ? personalBodyParts.join(",")
            : undefined,
        exercises: valid.map((ex) => {
          const memoStr = ex.isCardio
            ? `##CARDIO##${ex.memo?.trim() ? " " + ex.memo.trim() : ""}`
            : ex.memo?.trim() || undefined;
          return {
            name: ex.name,
            memo: memoStr || undefined,
            sets: (() => {
              const filled = ex.sets.filter((s) => s.reps);
              if (filled.length > 0) {
                return filled.map((s, i) => ({
                  setNumber: i + 1,
                  weight: s.weight ? Number(s.weight) : null,
                  reps: Number(s.reps),
                }));
              }
              // 세트 없이 운동명만 저장 — 백엔드가 빈 배열을 드롭하므로 더미 세트
              return [{ setNumber: 1, weight: null, reps: 0 }];
            })(),
          };
        }),
      };

      let res = await fetch(url, {
        method: editingWorkoutId ? "PUT" : "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${jwt}`,
        },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const message = await res.text();
        throw new Error(
          message ||
            (editingWorkoutId
              ? "수정 실패: 백엔드에 PUT /api/fitlog/{id} API가 있는지 확인해주세요."
              : "저장 실패"),
        );
      }

      resetPersonalForm(true);
      // 저장한 날짜로 달력 이동
      const saved = new Date(`${payload.date}T00:00:00`);
      const nowD = new Date();
      const savedOffset = (saved.getFullYear() - nowD.getFullYear()) * 12 + (saved.getMonth() - nowD.getMonth());
      setSelectedDate(payload.date);
      setMonthOffset(savedOffset);
      await fetchLogs(null, savedOffset);
      Alert.alert(
        "완료",
        editingWorkoutId
          ? "개인 운동이 수정됐어요!"
          : "개인 운동이 등록됐어요!",
      );
    } catch (e: any) {
      Alert.alert("오류", e?.message);
    } finally {
      setSaving(false);
    }
  };

  // 탭 포커스될 때마다 자동 새로고침 (현재 monthOffset 기준)
  useFocusEffect(
    useCallback(() => {
      const dp = freshDate.current;
      if (dp && /^\d{4}-\d{2}-\d{2}$/.test(dp)) {
        const d = new Date(`${dp}T00:00:00`);
        const nowD = new Date();
        setSelectedDate(dp);
        setMonthOffset((d.getFullYear() - nowD.getFullYear()) * 12 + (d.getMonth() - nowD.getMonth()));
      } else {
        setSelectedDate(toDateKey(new Date()));
        setMonthOffset(0);
      }
      fetchAll();
      if (!memberId) fetchMemberInfo();
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  // monthOffset 변경 시 날짜 리셋 + 재조회
  useEffect(() => {
    if (prevMonthOffset.current === monthOffset) return;
    prevMonthOffset.current = monthOffset;
    const range = getMonthInfo(monthOffset);
    const monthPrefix = toDateKey(range.first).slice(0, 7);
    if (!selectedDate.startsWith(monthPrefix)) {
      const todayKey = toDateKey(new Date());
      setSelectedDate(todayKey.startsWith(monthPrefix) ? todayKey : toDateKey(range.first));
    }
    fetchLogs(null, monthOffset);
  }, [monthOffset]);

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

  const dayPt = workoutLogs.filter(
    (l) =>
      String(l.date ?? (l as any).logDate).slice(0, 10) === selectedDate &&
      l.workoutType === "PT",
  );

  const dayFitLogs = workoutLogs.filter(
    (l) =>
      String(l.date ?? (l as any).logDate).slice(0, 10) === selectedDate &&
      l.workoutType === "PERSONAL",
  );
  const isToday = selectedDate === toDateKey(new Date());

  const renderWorkoutCard = (
    log: WorkoutLog,
    color: string,
    title: string,
    onEdit?: () => void,
  ) => {
    const exercises = log.exercises ?? [];
    const mediaList = log.mediaList ?? [];
    const isAllCardio = exercises.length > 0 && exercises.every((ex: any) => String(ex.memo ?? "").startsWith("##CARDIO##"));
    const anyLog = log as any;
    // 컨디션 스코어 기준
    // 4 = 최상 (최고의 컨디션, 모든 세트 완벽 소화)
    // 3 = 좋음  (컨디션 좋고 운동이 잘 됨)
    // 2 = 보통  (평범한 훈련, 큰 무리 없음)
    // 1 = 나쁨  (몸이 무겁거나 컨디션이 좋지 않음)
    const conditionLabel =
      anyLog.conditionScore === 4
        ? "최상"
        : anyLog.conditionScore === 3
          ? "좋음"
          : anyLog.conditionScore === 2
            ? "보통"
            : anyLog.conditionScore === 1
              ? "나쁨"
              : null;

    return (
      <View
        key={`${log.workoutId ?? title}-${log.date}-${log.workoutType}`}
        style={{
          borderWidth: 1,
          borderColor: Colors.border,
          borderRadius: 18,
          padding: 16,
          marginBottom: 14,
          backgroundColor: "#fff",
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "flex-start",
            justifyContent: "space-between",
            marginBottom: anyLog.painPoints || conditionLabel ? 8 : 14,
          }}
        >
          <View style={{ flex: 1 }}>
            <Text
              style={{ fontSize: 17, fontWeight: "900", color: Colors.text }}
            >
              {title}
            </Text>
            <Text
              style={{ fontSize: 12, color: Colors.textMuted, marginTop: 3 }}
            >
              {log.date} · {exercises.length}개 운동
            </Text>
          </View>

          {onEdit && (
            <TouchableOpacity
              onPress={onEdit}
              style={{
                borderWidth: 1,
                borderColor: color + "44",
                backgroundColor: color + "12",
                borderRadius: 999,
                paddingHorizontal: 14,
                paddingVertical: 7,
              }}
            >
              <Text style={{ fontSize: 12, fontWeight: "800", color }}>
                수정
              </Text>
            </TouchableOpacity>
          )}
        </View>

        {/* 부위 + 컨디션 */}
        {(anyLog.painPoints || conditionLabel) && (
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              gap: 6,
              marginBottom: 12,
            }}
          >
            {anyLog.painPoints &&
              anyLog.painPoints
                .split(",")
                .map((p: string) => p.trim())
                .filter(Boolean)
                .map((part: string) => (
                  <View
                    key={part}
                    style={{
                      backgroundColor: color + "18",
                      borderRadius: 20,
                      paddingHorizontal: 10,
                      paddingVertical: 3,
                      borderWidth: 1,
                      borderColor: color + "44",
                    }}
                  >
                    <Text style={{ fontSize: 11, fontWeight: "700", color }}>
                      {part}
                    </Text>
                  </View>
                ))}
            {conditionLabel && (
              <View
                style={{
                  backgroundColor: Colors.bgSub,
                  borderRadius: 20,
                  paddingHorizontal: 10,
                  paddingVertical: 3,
                  borderWidth: 1,
                  borderColor: Colors.border,
                }}
              >
                <Text
                  style={{
                    fontSize: 11,
                    fontWeight: "700",
                    color: Colors.textSub,
                  }}
                >
                  컨디션 {conditionLabel}
                </Text>
              </View>
            )}
          </View>
        )}

        {anyLog.memo ? (
          <View style={{ marginBottom: 12 }}>
            <Text style={{ fontSize: 12, fontWeight: "700", color: Colors.textSub, marginBottom: 3 }}>특이사항</Text>
            <Text style={{ fontSize: 13, color: Colors.text, lineHeight: 20 }}>{anyLog.memo}</Text>
          </View>
        ) : null}

        {exercises.filter((exercise: any) => !String(exercise.memo ?? "").startsWith("##CARDIO##")).map((exercise: any, exIdx: number) => {
          const allSets = exercise.sets ?? [];
          // reps=0인 더미 세트(운동명만 저장된 경우) 제외
          const sets = allSets.filter((s: any) => Number(s.reps) > 0 || Number(s.weight) > 0);
          const rawMemo: string = exercise.memo ?? "";
          const isCardioEx = rawMemo.startsWith("##CARDIO##");
          const displayMemo = isCardioEx ? rawMemo.replace("##CARDIO##", "").trim() : rawMemo;
          const mediaList = getExerciseMediaList(exercise);
          const mediaKey = getExerciseMediaKey(log, exercise, exIdx);
          const isMediaOpen = !!expandedExerciseMediaKeys[mediaKey];

          return (
            <View
              key={`${exercise.name}-${exIdx}`}
              style={{
                backgroundColor: Colors.bgSub,
                borderRadius: 16,
                padding: 13,
                marginBottom: exIdx === exercises.length - 1 ? 0 : 10,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  marginBottom: 10,
                }}
              >
                <Text
                  style={{
                    fontSize: 15,
                    fontWeight: "900",
                    color: Colors.text,
                    flex: 1,
                  }}
                >
                  {exercise.name}
                </Text>
                {mediaList.length > 0 ? (
                  <TouchableOpacity
                    onPress={() =>
                      setExpandedExerciseMediaKeys((prev) => ({
                        ...prev,
                        [mediaKey]: !prev[mediaKey],
                      }))
                    }
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: "800", color }}>
                      {getExerciseMediaToggleLabel(mediaList, isMediaOpen)}
                    </Text>
                  </TouchableOpacity>
                ) : null}
              </View>

              {isCardioEx ? (
                /* 유산소 표시 */
                <View style={{
                  backgroundColor: "#FF6B3510",
                  borderRadius: 8,
                  padding: 10,
                  marginTop: 4,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  borderWidth: 1,
                  borderColor: "#FF6B3530",
                }}>
                  <Text style={{ fontSize: 13, fontWeight: "900", color: "#FF6B35" }}>
                    🏃 유산소
                  </Text>
                  {sets[0]?.reps ? (
                    <Text style={{ fontSize: 14, fontWeight: "800", color: Colors.text }}>
                      {sets[0].reps}분
                      {Number(sets[0]?.weight) > 0 ? ` · ${sets[0].weight}km` : ""}
                    </Text>
                  ) : null}
                </View>
              ) : sets.length === 0 ? null : (
              <View
                style={{
                  borderWidth: 1,
                  borderColor: Colors.border,
                  borderRadius: 8,
                  overflow: "hidden",
                  marginTop: 4,
                }}
              >
                {/* 헤더 */}
                <View
                  style={{
                    flexDirection: "row",
                    backgroundColor: "#f6f7f6",
                    borderBottomWidth: 1,
                    borderBottomColor: Colors.border,
                  }}
                >
                  {[
                    { label: "SET", flex: 0.7 },
                    { label: "KG", flex: 1 },
                    { label: "REP", flex: 1 },
                  ].map((col, idx) => (
                    <View
                      key={col.label}
                      style={{
                        flex: col.flex,
                        alignItems: "center",
                        paddingVertical: 5,
                        borderRightWidth: idx < 2 ? 1 : 0,
                        borderRightColor: Colors.border,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 10,
                          fontWeight: "800",
                          color: Colors.textMuted,
                        }}
                      >
                        {col.label}
                      </Text>
                    </View>
                  ))}
                </View>
                {/* 세트 rows */}
                {sets.map((set: any, setIdx: number) => (
                  <View
                    key={`${setIdx}-${set.weight}-${set.reps}`}
                    style={{
                      flexDirection: "row",
                      borderTopWidth: setIdx === 0 ? 0 : 1,
                      borderTopColor: "#edf0ed",
                    }}
                  >
                    <View
                      style={{
                        flex: 0.7,
                        alignItems: "center",
                        paddingVertical: 6,
                        borderRightWidth: 1,
                        borderRightColor: Colors.border,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 12,
                          fontWeight: "800",
                          color: Colors.textSub,
                        }}
                      >
                        {setIdx + 1}
                      </Text>
                    </View>
                    <View
                      style={{
                        flex: 1,
                        alignItems: "center",
                        paddingVertical: 6,
                        borderRightWidth: 1,
                        borderRightColor: Colors.border,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 12,
                          fontWeight: "900",
                          color,
                        }}
                      >
                        {Number(set.weight) > 0 ? set.weight : "맨몸"}
                      </Text>
                    </View>
                    <View
                      style={{
                        flex: 1,
                        alignItems: "center",
                        paddingVertical: 6,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 12,
                          fontWeight: "900",
                          color,
                        }}
                      >
                        {set.reps}
                      </Text>
                    </View>
                  </View>
                ))}
              </View>
              )}
              {displayMemo ? (
                <View
                  style={{
                    marginTop: 8,
                    paddingTop: 8,
                    borderTopWidth: 1,
                    borderTopColor: Colors.border,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 12,
                      color: Colors.textSub,
                      fontStyle: "italic",
                    }}
                  >
                    메모: {displayMemo}
                  </Text>
                </View>
              ) : null}

              {isMediaOpen && mediaList.length > 0 ? (
                <View style={{ marginTop: 9, gap: 8 }}>
                  {mediaList.map((media: any, mediaIdx: number) => {
                    const isVideo = String(media.mediaType).toUpperCase() === "VIDEO";
                    return (
                      <TouchableOpacity
                        key={`${media.url}-${mediaIdx}`}
                        activeOpacity={0.9}
                        onPress={() => {
                          setMediaGallery(mediaList);
                          setMediaGalleryIndex(mediaIdx);
                        }}
                        style={{
                          overflow: "hidden",
                          borderRadius: 12,
                          borderWidth: 1,
                          borderColor: Colors.border,
                          backgroundColor: "#fff",
                        }}
                      >
                        {isVideo ? (
                          <Video
                            source={{ uri: media.url }}
                            style={{ width: "100%", height: 220 }}
                            resizeMode={ResizeMode.CONTAIN}
                            useNativeControls
                            shouldPlay={false}
                            onError={() => {}}
                          />
                        ) : (
                          <Image
                            source={{ uri: media.url }}
                            style={{ width: "100%", height: 220 }}
                            resizeMode="contain"
                          />
                        )}
                      </TouchableOpacity>
                    );
                  })}
                </View>
              ) : null}
            </View>
          );
        })}

        {anyLog.feedback && !isAllCardio ? (
          <View
            style={{
              marginTop: 12,
              paddingTop: 12,
              borderTopWidth: 1,
              borderTopColor: Colors.border,
              backgroundColor: "#fffbf0",
              borderRadius: 10,
              padding: 10,
            }}
          >
            <Text style={{ fontSize: 11, fontWeight: "800", color: "#8a6500", marginBottom: 3 }}>
              💬 트레이너 피드백
            </Text>
            <Text style={{ fontSize: 13, color: "#5a4200", lineHeight: 20 }}>
              {anyLog.feedback}
            </Text>
          </View>
        ) : null}

        {/* 사진/영상 보기 버튼 */}
        {mediaList.length > 0 && (
          <View
            style={{
              marginTop: 12,
              paddingTop: 12,
              borderTopWidth: 1,
              borderTopColor: Colors.border,
            }}
          >
            <TouchableOpacity
              onPress={() => {
                setMediaGallery(mediaList);
                setMediaGalleryIndex(0);
              }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
                paddingVertical: 10,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: color + "44",
                backgroundColor: color + "0d",
              }}
            >
              <Text style={{ fontSize: 13, fontWeight: "700", color }}>
                사진 / 영상 보기
              </Text>
              <Text style={{ fontSize: 12, color: Colors.textMuted }}>
                ({mediaList.length})
              </Text>
            </TouchableOpacity>
          </View>
        )}

        {/* 챌린지 */}
        {(() => {
          const logMissions = missions.filter(
            (m) => m.workoutLogId != null && Number(m.workoutLogId) === Number(log.workoutId),
          );
          if (logMissions.length === 0) return null;
          const doneCount = logMissions.filter((m) => m.status === "DONE").length;
          return (
            <View
              style={{
                marginTop: 12,
                paddingTop: 12,
                borderTopWidth: 1,
                borderTopColor: Colors.border,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  marginBottom: 8,
                }}
              >
                <Text style={{ fontSize: 12, fontWeight: "700", color: "#f97316" }}>
                  챌린지
                </Text>
                <Text style={{ fontSize: 11, color: "#f9731699", marginLeft: "auto" }}>
                  {doneCount}/{logMissions.length} 완료
                </Text>
              </View>
              {logMissions.map((m) => {
                const isDone = m.status === "DONE";
                const isFailed = m.status === "FAILED";
                return (
                  <View
                    key={m.id}
                    style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4 }}
                  >
                    <View
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: 4,
                        backgroundColor: "#f97316",
                      }}
                    />
                    <Text
                      style={{
                        flex: 1,
                        fontSize: 13,
                        color: isDone ? Colors.textMuted : isFailed ? "#ef444499" : Colors.text,
                        textDecorationLine: isDone ? "line-through" : "none",
                      }}
                    >
                      {m.content}
                    </Text>
                  </View>
                );
              })}
            </View>
          );
        })()}
      </View>
    );
  };

  return (
    <>
      <KeyboardAwareScrollView
        ref={mainScrollRef}
        style={{ flex: 1, backgroundColor: "#fff" }}
        contentContainerStyle={{
          padding: 20,
          paddingTop: 68,
          paddingBottom: 32,
        }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => fetchAll(true)}
            tintColor={Colors.green}
          />
        }
      >
        {/* 헤더 */}
        <View style={{ flexDirection: "row", alignItems: "center", marginBottom: 2 }}>
          {fromNotifications && (
            <TouchableOpacity
              onPress={() => router.push("/(tabs)/member/notifications" as any)}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              style={{ marginRight: 6, marginLeft: -4 }}
            >
              <Text style={{ fontSize: 30, color: Colors.green, lineHeight: 34 }}>‹</Text>
            </TouchableOpacity>
          )}
          <Text style={{ fontSize: 22, fontWeight: "800", color: Colors.text, flex: 1 }}>
            운동 로그
          </Text>
          <TouchableOpacity
            onPress={openMenuPanel}
            style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
          >
            <Text style={{ fontSize: 22, color: "#4B5563", fontWeight: "700", letterSpacing: 2 }}>⋮</Text>
          </TouchableOpacity>
        </View>

        {/* 캘린더 (트레이너 화면과 동일: 주간 ↔ 월간) */}
        {(() => {
          const DOT_PT = Colors.green;
          const DOT_SELF = "#3B7BEA";
          const todayKey = toDateKey(new Date());
          const f = (d: Date) => `${d.getMonth() + 1}/${d.getDate()}`;
          const isThisWeek = weekMonday.getTime() === todayMonday.getTime();
          const dayColor = (i: number) => (i === 5 ? "#2F6FE0" : i === 6 ? "#D14343" : "#6B7280");
          const Dots = ({ dateKey, isSel }: { dateKey: string; isSel: boolean }) => {
            const dots = [ptDates.has(dateKey) && DOT_PT, fitDates.has(dateKey) && DOT_SELF].filter(Boolean) as string[];
            if (!dots.length) return <View style={{ height: 5 }} />;
            return (
              <View style={{ flexDirection: "row", gap: 3, height: 5, alignItems: "center" }}>
                {dots.map((bg, i) => (
                  <View key={i} style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: isSel ? "#FFFFFF" : bg }} />
                ))}
              </View>
            );
          };
          const legend = (
            <View style={{ flexDirection: "row", gap: 10, paddingTop: 2, marginTop: 0, justifyContent: "flex-end" }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: DOT_PT }} />
                <Text style={{ fontSize: 12, color: "#4B5563" }}>PT</Text>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: DOT_SELF }} />
                <Text style={{ fontSize: 12, color: "#4B5563" }}>개인운동</Text>
              </View>
            </View>
          );
          const weekdayHeader = (
            <View style={{ flexDirection: "row", paddingVertical: 2 }}>
              {DAYS.map((d, i) => (
                <View key={d} style={{ flex: 1, alignItems: "center" }}>
                  <Text style={{ fontSize: 12, color: dayColor(i) }}>{d}</Text>
                </View>
              ))}
            </View>
          );
          const arrowBtn = (label: string, onPress: () => void, disabled = false) => (
            <TouchableOpacity
              onPress={onPress}
              disabled={disabled}
              style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center", opacity: disabled ? 0.3 : 1 }}
            >
              <Text style={{ fontSize: 22, color: Colors.green, lineHeight: 28 }}>{label}</Text>
            </TouchableOpacity>
          );

          if (!calExpanded) {
            return (
              <View style={{ backgroundColor: "#F4F6FA", borderRadius: 18, padding: 10, marginBottom: 16 }}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                  {arrowBtn("‹", () => shiftWeek(-1))}
                  <TouchableOpacity
                    onPress={() => setCalExpanded(true)}
                    style={{ height: 36, paddingHorizontal: 12, flexDirection: "row", alignItems: "center", gap: 4 }}
                  >
                    <Text style={{ fontSize: 14, fontWeight: "600", color: "#374151" }}>
                      {(isThisWeek ? "이번 주 " : "") + `${f(weekDays[0])} ~ ${f(weekDays[6])}`}
                    </Text>
                    <Text style={{ fontSize: 20, color: "#4B5563" }}>▾</Text>
                  </TouchableOpacity>
                  {arrowBtn("›", () => shiftWeek(1), !canGoNextWeek)}
                </View>
                {weekdayHeader}
                <View style={{ flexDirection: "row", gap: 2 }}>
                  {weekDays.map((date, i) => {
                    const key = toDateKey(date);
                    const isSel = selectedDate === key;
                    const isTodayD = key === todayKey;
                    return (
                      <TouchableOpacity
                        key={i}
                        onPress={() => setSelectedDate(key)}
                        style={{
                          flex: 1,
                          height: 54,
                          borderRadius: 12,
                          backgroundColor: isSel ? "#2E8B57" : "transparent",
                          alignItems: "center",
                          justifyContent: "center",
                          gap: 4,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 15,
                            fontWeight: isSel || isTodayD ? "700" : "500",
                            color: isSel ? "#FFFFFF" : isTodayD ? "#2E8B57" : "#1C1F23",
                          }}
                        >
                          {date.getDate()}
                        </Text>
                        <Dots dateKey={key} isSel={isSel} />
                      </TouchableOpacity>
                    );
                  })}
                </View>
                {legend}
              </View>
            );
          }

          const cells: (Date | null)[] = [...monthInfo.cells];
          return (
            <View style={{ backgroundColor: "#F4F6FA", borderRadius: 18, padding: 10, marginBottom: 16 }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                {arrowBtn("‹", () => setMonthOffset((m) => m - 1))}
                <TouchableOpacity
                  onPress={() => setCalExpanded(false)}
                  style={{ height: 36, paddingHorizontal: 12, flexDirection: "row", alignItems: "center", gap: 4 }}
                >
                  <Text style={{ fontSize: 14, fontWeight: "600", color: "#374151" }}>
                    {monthInfo.first.getFullYear()}년 {monthInfo.first.getMonth() + 1}월
                  </Text>
                  <Text style={{ fontSize: 20, color: "#4B5563" }}>▴</Text>
                </TouchableOpacity>
                {arrowBtn("›", () => setMonthOffset((m) => Math.min(m + 1, 0)), monthOffset >= 0)}
              </View>
              {weekdayHeader}
              <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
                {cells.map((date, i) => {
                  if (!date) return <View key={i} style={{ width: `${100 / 7}%` as any, height: 42 }} />;
                  const key = toDateKey(date);
                  const isSel = selectedDate === key;
                  const isTodayD = key === todayKey;
                  return (
                    <TouchableOpacity
                      key={i}
                      onPress={() => {
                        setSelectedDate(key);
                        setCalExpanded(false);
                      }}
                      style={{
                        width: `${100 / 7}%` as any,
                        height: 42,
                        borderRadius: 12,
                        backgroundColor: isSel ? "#2E8B57" : "transparent",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 4,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 14,
                          fontWeight: isSel || isTodayD ? "700" : "500",
                          color: isSel ? "#FFFFFF" : isTodayD ? "#2E8B57" : "#1C1F23",
                        }}
                      >
                        {date.getDate()}
                      </Text>
                      <Dots dateKey={key} isSel={isSel} />
                    </TouchableOpacity>
                  );
                })}
              </View>
              {legend}
            </View>
          );
        })()}

        {/* 선택 날짜 + 개인운동 추가 버튼 */}
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 12,
          }}
        >
          <Text style={{ fontSize: 15, fontWeight: "700", color: Colors.textSub }}>
            {selectedDate} 기록
          </Text>
          <TouchableOpacity
            onPress={openPersonalForm}
            accessibilityLabel="개인운동 등록"
            style={{
              width: 34,
              height: 34,
              borderRadius: 10,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: showAddModal ? Colors.border : Colors.blue + "22",
              borderWidth: 1,
              borderColor: showAddModal ? Colors.border : Colors.blue + "55",
            }}
          >
            <Text
              style={{
                fontSize: 22,
                lineHeight: 26,
                fontWeight: "600",
                color: showAddModal ? Colors.textSub : Colors.blue,
              }}
            >
              {showAddModal ? "×" : "+"}
            </Text>
          </TouchableOpacity>
        </View>

        {/* 개인운동 입력폼은 하단 모달에서 표시 */}

        {/* PT 기록 */}
        {dayPt.length > 0 && (
          <View style={{ marginBottom: 14 }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                marginBottom: 10,
              }}
            >
              <View
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  backgroundColor: Colors.green,
                }}
              />
              <Text
                style={{ fontSize: 15, fontWeight: "900", color: Colors.text }}
              >
                PT 수업
              </Text>
            </View>

            {dayPt.map((log) => (
              <View key={`pt-wrap-${log.workoutId}`}>
                {renderWorkoutCard(log, Colors.green, "PT 수업 완료")}
              </View>
            ))}
          </View>
        )}

        {/* 개인 운동 기록 */}
        {dayFitLogs.length > 0 && (
          <View style={{ marginBottom: 14 }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                marginBottom: 10,
              }}
            >
              <View
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  backgroundColor: Colors.blue,
                }}
              />
              <Text
                style={{ fontSize: 15, fontWeight: "900", color: Colors.text }}
              >
                개인 운동
              </Text>
            </View>

            {dayFitLogs.map((log) => (
              <View key={`fit-wrap-${log.workoutId}`}>
                {renderWorkoutCard(
                  log,
                  Colors.blue,
                  "개인 운동 완료",
                  () => startEditPersonalLog(log),
                )}
              </View>
            ))}
          </View>
        )}

        {/* 댓글 — 하루 전체 하단에 하나만 */}
        {trainerPlan && (() => {
          const commentId = dayPt.find(l => l.workoutId)?.workoutId
            ?? dayFitLogs.find(l => l.workoutId)?.workoutId;
          return commentId ? (
            <CommentSection targetType="WORKOUT_LOG" targetId={commentId} />
          ) : null;
        })()}

        {dayPt.length === 0 && dayFitLogs.length === 0 && (
          <View style={{ alignItems: "center", paddingVertical: 40 }}>
            <Text style={{ fontSize: 32, marginBottom: 8 }}>🏋️</Text>
            <Text style={{ fontSize: 14, color: Colors.textMuted }}>
              이날 운동 기록이 없어요
            </Text>
            <Text
              style={{
                fontSize: 13,
                color: Colors.textMuted,
                marginTop: 4,
              }}
            >
              + 개인운동 버튼으로 기록해보세요!
            </Text>
          </View>
        )}
      </KeyboardAwareScrollView>

      {/* 오운완 인증샷 모달 */}
      <OuwanCard
        visible={ouwanVisible}
        onClose={() => setOuwanVisible(false)}
        date={selectedDate}
        exercises={[
          ...dayPt.flatMap((log: any) =>
            (log.exercises ?? []).map((ex: any) => ex.name ?? ex.exerciseName ?? "")
          ),
          ...dayFitLogs.flatMap((log: any) =>
            (log.exercises ?? []).map((ex: any) => ex.name ?? ex.exerciseName ?? "")
          ),
        ].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i)}
        sessionType={dayPt.length > 0 ? "PT" : "개인운동"}
      />

      {/* 개인운동 입력폼 (오른쪽 슬라이드 패널) */}
      {addPanelMounted && (
        <Animated.View
          style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0, zIndex: 999, transform: [{ translateX: addSlide }] }}
        >
          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : "height"}
            style={{ flex: 1, backgroundColor: "#FFFFFF", paddingTop: insets.top }}
          >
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
                onPress={() => resetPersonalForm()}
                style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
              >
                <Text style={{ fontSize: 28, color: Colors.green, lineHeight: 32 }}>‹</Text>
              </TouchableOpacity>
              <Text style={{ fontSize: 19, fontWeight: "700", letterSpacing: -0.4, color: Colors.text }}>
                {editingWorkoutId ? "개인운동 수정" : "개인운동 등록"}
              </Text>
              <View style={{ flex: 1 }} />
              <View style={{ paddingRight: 12 }}>
                <LogDateField value={formDate ?? selectedDate} onChange={setFormDate} />
              </View>
            </View>

            <ScrollView
              style={{ flex: 1, paddingHorizontal: 20 }}
              contentContainerStyle={{ paddingTop: 16, paddingBottom: insets.bottom + 32 }}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              {/* 부위 선택 */}
              <View style={{ marginBottom: 10 }}>
                <Text
                  style={{
                    fontSize: 12,
                    fontWeight: "700",
                    color: Colors.textSub,
                    marginBottom: 6,
                  }}
                >
                  부위 (복수 선택)
                </Text>
                <View
                  style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}
                >
                  {["가슴", "등", "어깨", "팔", "하체", "코어", "전신"].map(
                    (part) => {
                      const selected = personalBodyParts.includes(part);
                      return (
                        <TouchableOpacity
                          key={part}
                          onPress={() =>
                            setPersonalBodyParts(
                              selected
                                ? personalBodyParts.filter((p) => p !== part)
                                : [...personalBodyParts, part],
                            )
                          }
                          style={{
                            paddingHorizontal: 12,
                            paddingVertical: 5,
                            borderRadius: 20,
                            backgroundColor: selected
                              ? Colors.blue
                              : Colors.bgSub,
                            borderWidth: 1,
                            borderColor: selected ? Colors.blue : Colors.border,
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 12,
                              fontWeight: "700",
                              color: selected ? "#fff" : Colors.textSub,
                            }}
                          >
                            {part}
                          </Text>
                        </TouchableOpacity>
                      );
                    },
                  )}
                </View>
              </View>

              {/* 컨디션 선택 */}
              <View style={{ marginBottom: 12 }}>
                <Text
                  style={{
                    fontSize: 12,
                    fontWeight: "700",
                    color: Colors.textSub,
                    marginBottom: 6,
                  }}
                >
                  컨디션
                </Text>
                <View style={{ flexDirection: "row", gap: 6 }}>
                  {/* 컨디션 선택 칩
                    4 = 최상: 최고의 컨디션, 모든 세트 완벽 소화
                    3 = 좋음: 컨디션 좋고 운동이 잘 됨
                    2 = 보통: 평범한 훈련, 큰 무리 없음
                    1 = 나쁨: 몸이 무겁거나 컨디션이 좋지 않음 */}
                  {[
                    { label: "최상", value: 4 },
                    { label: "좋음", value: 3 },
                    { label: "보통", value: 2 },
                    { label: "나쁨", value: 1 },
                  ].map(({ label, value }) => {
                    const selected = personalCondition === value;
                    return (
                      <TouchableOpacity
                        key={value}
                        onPress={() =>
                          setPersonalCondition(selected ? null : value)
                        }
                        style={{
                          flex: 1,
                          paddingVertical: 6,
                          borderRadius: 20,
                          backgroundColor: selected
                            ? Colors.blue
                            : Colors.bgSub,
                          borderWidth: 1,
                          borderColor: selected ? Colors.blue : Colors.border,
                          alignItems: "center",
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 12,
                            fontWeight: "700",
                            color: selected ? "#fff" : Colors.textSub,
                          }}
                        >
                          {label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              {exercises.map((ex, ei) => (
                <View
                  key={`exercise-${ei}`}
                  style={{
                    backgroundColor: "#fff",
                    borderRadius: 10,
                    padding: 8,
                    marginBottom: 6,
                    borderWidth: 1,
                    borderColor: Colors.border,
                  }}
                >
                  {/* 웨이트/유산소 토글 */}
                  <View style={{ flexDirection: "row", gap: 5, marginBottom: 8 }}>
                    {[
                      { label: "웨이트", value: false },
                      { label: "유산소", value: true },
                    ].map(({ label, value }) => {
                      const active = !!ex.isCardio === value;
                      return (
                        <TouchableOpacity
                          key={label}
                          onPress={() => {
                            const u = [...exercises];
                            u[ei].isCardio = value;
                            // 유산소로 전환 시 세트를 1개로 초기화
                            if (value && u[ei].sets.length > 1) {
                              u[ei].sets = [{ weight: "", reps: "" }];
                            }
                            setExercises(u);
                          }}
                          style={{
                            paddingHorizontal: 12,
                            paddingVertical: 4,
                            borderRadius: 20,
                            backgroundColor: active ? (value ? "#FF6B3520" : Colors.blue + "20") : Colors.bgSub,
                            borderWidth: 1.5,
                            borderColor: active ? (value ? "#FF6B35" : Colors.blue) : Colors.border,
                          }}
                        >
                          <Text style={{
                            fontSize: 11,
                            fontWeight: "800",
                            color: active ? (value ? "#FF6B35" : Colors.blue) : Colors.textMuted,
                          }}>
                            {label}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>

                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 8,
                      marginBottom: 8,
                      position: "relative",
                      zIndex: 100,
                    }}
                  >
                    <TextInput
                      value={ex.name}
                      onChangeText={(v) => {
                        const u = [...exercises];
                        u[ei].name = v;
                        setExercises(u);
                        setNameSelected((prev) => ({
                          ...prev,
                          [ei]: false,
                        }));
                        if (!ex.isCardio) fetchSuggestion(v, ei);
                      }}
                      onSubmitEditing={() =>
                        setNameSelected((prev) => ({ ...prev, [ei]: true }))
                      }
                      returnKeyType="done"
                      placeholder={ex.isCardio ? "유산소 종목 (예: 런닝머신)" : "운동명"}
                      placeholderTextColor={Colors.textPlaceholder}
                      style={{
                        flex: 1,
                        backgroundColor: Colors.bgSub,
                        borderWidth: 1,
                        borderColor: ex.isCardio ? "#FF6B3544" : Colors.border,
                        borderRadius: 9,
                        paddingHorizontal: 9,
                        paddingVertical: 0,
                        height: 32,
                        fontSize: 13,
                        fontWeight: "800",
                        color: Colors.text,
                      }}
                    />

                    {ex.name.trim().length > 0 &&
                      suggestions[ei] === null &&
                      !nameSelected[ei] &&
                      (() => {
                        const allSources = [
                          ...workoutLogs,
                          ...allLogsCache.current,
                        ];
                        const q = ex.name.replaceAll(" ", "").toLowerCase();
                        return allSources.some((log: any) =>
                          (log.exercises ?? []).some((item: any) =>
                            String(item.name ?? "")
                              .replaceAll(" ", "")
                              .toLowerCase()
                              .includes(q),
                          ),
                        );
                      })() && (
                        <View
                          style={{
                            position: "absolute",
                            left: 0,
                            right: exercises.length > 1 ? 46 : 0,
                            top: 42,
                            zIndex: 200,
                            backgroundColor: "#fff",
                            borderWidth: 1,
                            borderColor: Colors.blue + "33",
                            borderRadius: 10,
                            overflow: "hidden",
                          }}
                        >
                          {Array.from(
                            new Set(
                              [...workoutLogs, ...allLogsCache.current].flatMap(
                                (log: any) =>
                                  (log.exercises ?? [])
                                    .map((item: any) => String(item.name ?? ""))
                                    .filter((name: string) =>
                                      name
                                        .replaceAll(" ", "")
                                        .toLowerCase()
                                        .includes(
                                          ex.name
                                            .replaceAll(" ", "")
                                            .toLowerCase(),
                                        ),
                                    ),
                              ),
                            ),
                          )
                            .slice(0, 4)
                            .map((name: string) => (
                              <TouchableOpacity
                                key={name}
                                onPress={() => {
                                  const u = [...exercises];
                                  u[ei].name = name;
                                  setExercises(u);
                                  setNameSelected((prev) => ({
                                    ...prev,
                                    [ei]: true,
                                  }));
                                  fetchSuggestion(name, ei);
                                }}
                                style={{
                                  paddingHorizontal: 12,
                                  paddingVertical: 9,
                                  borderBottomWidth: 1,
                                  borderBottomColor: Colors.border,
                                }}
                              >
                                <Text
                                  style={{
                                    fontSize: 13,
                                    fontWeight: "800",
                                    color: Colors.text,
                                  }}
                                >
                                  {name}
                                </Text>
                              </TouchableOpacity>
                            ))}
                        </View>
                      )}

                    {exercises.length > 1 && (
                      <TouchableOpacity
                        onPress={() => {
                          setExercises(exercises.filter((_, i) => i !== ei));
                          setSuggestions((prev) => {
                            const n = { ...prev };
                            delete n[ei];
                            return n;
                          });
                        }}
                        style={{
                          width: 32,
                          height: 32,
                          borderRadius: 8,
                          backgroundColor: Colors.bgSub,
                          justifyContent: "center",
                          alignItems: "center",
                          borderWidth: 1,
                          borderColor: Colors.border,
                        }}
                      >
                        <Text style={{ fontSize: 16, color: Colors.textMuted }}>
                          ×
                        </Text>
                      </TouchableOpacity>
                    )}
                  </View>

                  {ex.isCardio ? (
                    /* ── 유산소 입력 (시간 + 거리) ── */
                    <View style={{ gap: 8 }}>
                      <View style={{ flexDirection: "row", gap: 8 }}>
                        <View style={{ flex: 1 }}>
                          <Text style={{ fontSize: 10, fontWeight: "700", color: "#FF6B35", marginBottom: 3 }}>시간 (분)</Text>
                          <View style={{
                            height: 36,
                            flexDirection: "row",
                            alignItems: "center",
                            backgroundColor: "#FF6B3508",
                            borderRadius: 8,
                            borderWidth: 1.5,
                            borderColor: "#FF6B3544",
                            paddingHorizontal: 10,
                          }}>
                            <TextInput
                              value={ex.sets[0]?.reps ?? ""}
                              onChangeText={(v) => {
                                const u = [...exercises];
                                if (!u[ei].sets[0]) u[ei].sets[0] = { weight: "", reps: "" };
                                u[ei].sets[0].reps = v;
                                setExercises(u);
                              }}
                              placeholder="0"
                              placeholderTextColor={Colors.textPlaceholder}
                              keyboardType="number-pad"
                              style={{ flex: 1, fontSize: 14, fontWeight: "700", color: Colors.text, paddingVertical: 0 }}
                            />
                            <Text style={{ fontSize: 12, color: "#FF6B35", fontWeight: "700" }}>분</Text>
                          </View>
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={{ fontSize: 10, fontWeight: "700", color: "#FF6B35", marginBottom: 3 }}>거리 (선택)</Text>
                          <View style={{
                            height: 36,
                            flexDirection: "row",
                            alignItems: "center",
                            backgroundColor: "#FF6B3508",
                            borderRadius: 8,
                            borderWidth: 1.5,
                            borderColor: "#FF6B3544",
                            paddingHorizontal: 10,
                          }}>
                            <TextInput
                              value={ex.sets[0]?.weight ?? ""}
                              onChangeText={(v) => {
                                const u = [...exercises];
                                if (!u[ei].sets[0]) u[ei].sets[0] = { weight: "", reps: "" };
                                u[ei].sets[0].weight = v;
                                setExercises(u);
                              }}
                              placeholder="0"
                              placeholderTextColor={Colors.textPlaceholder}
                              keyboardType="decimal-pad"
                              style={{ flex: 1, fontSize: 14, fontWeight: "700", color: Colors.text, paddingVertical: 0 }}
                            />
                            <Text style={{ fontSize: 12, color: "#FF6B35", fontWeight: "700" }}>km</Text>
                          </View>
                        </View>
                      </View>
                    </View>
                  ) : (
                  /* ── 웨이트 세트 입력 ── */
                  ex.sets.map((s, si) => (
                    <View
                      key={`set-${ei}-${si}`}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        marginBottom: si === ex.sets.length - 1 ? 0 : 6,
                      }}
                    >
                      <View
                        style={{
                          width: 28,
                          height: 28,
                          borderRadius: 8,
                          backgroundColor: Colors.blue,
                          justifyContent: "center",
                          alignItems: "center",
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 12,
                            fontWeight: "900",
                            color: "#fff",
                          }}
                        >
                          {si + 1}
                        </Text>
                      </View>

                      <View
                        style={{
                          flex: 1,
                          height: 30,
                          flexDirection: "row",
                          alignItems: "center",
                          backgroundColor: Colors.bgSub,
                          borderRadius: 8,
                          borderWidth: 1,
                          borderColor: Colors.border,
                          paddingHorizontal: 8,
                        }}
                      >
                        <TextInput
                          value={s.weight}
                          onChangeText={(v) => {
                            const u = [...exercises];
                            u[ei].sets[si].weight = v;
                            setExercises(u);
                          }}
                          placeholder="0"
                          placeholderTextColor={Colors.textPlaceholder}
                          keyboardType="decimal-pad"
                          style={{
                            flex: 1,
                            height: 30,
                            fontSize: 13,
                            color: Colors.text,
                            paddingVertical: 0,
                          }}
                        />
                        <Text style={{ fontSize: 11, color: Colors.textMuted }}>
                          kg
                        </Text>
                      </View>

                      <View
                        style={{
                          flex: 1,
                          height: 30,
                          flexDirection: "row",
                          alignItems: "center",
                          backgroundColor: Colors.bgSub,
                          borderRadius: 8,
                          borderWidth: 1,
                          borderColor: Colors.border,
                          paddingHorizontal: 8,
                        }}
                      >
                        <TextInput
                          value={s.reps}
                          onChangeText={(v) => {
                            const u = [...exercises];
                            u[ei].sets[si].reps = v;
                            setExercises(u);
                          }}
                          placeholder="0"
                          placeholderTextColor={Colors.textPlaceholder}
                          keyboardType="number-pad"
                          style={{
                            flex: 1,
                            height: 30,
                            fontSize: 13,
                            color: Colors.text,
                            paddingVertical: 0,
                          }}
                        />
                        <Text style={{ fontSize: 11, color: Colors.textMuted }}>
                          회
                        </Text>
                      </View>

                      {ex.sets.length > 1 && (
                        <TouchableOpacity
                          onPress={() => {
                            const u = [...exercises];
                            u[ei].sets = u[ei].sets.filter((_, i) => i !== si);
                            setExercises(u);
                          }}
                          style={{
                            width: 24,
                            height: 30,
                            justifyContent: "center",
                            alignItems: "center",
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 16,
                              color: Colors.textMuted,
                            }}
                          >
                            ×
                          </Text>
                        </TouchableOpacity>
                      )}

                      {si === ex.sets.length - 1 && (
                        <TouchableOpacity
                          onPress={() => {
                            const u = [...exercises];
                            u[ei].sets.push({ weight: "", reps: "" });
                            setExercises(u);
                          }}
                          style={{
                            width: 30,
                            height: 30,
                            borderRadius: 8,
                            backgroundColor: Colors.blue,
                            justifyContent: "center",
                            alignItems: "center",
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 20,
                              color: "#fff",
                              fontWeight: "900",
                            }}
                          >
                            +
                          </Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  ))
                  )}

                  {suggestions[ei] && suggestions[ei]!.sets.filter((s: any) => Number(s.reps) > 0 || Number(s.weight) > 0).length > 0 && (
                    <View
                      style={{
                        backgroundColor: Colors.blue + "12",
                        borderRadius: 10,
                        padding: 8,
                        marginTop: 10,
                        borderWidth: 1,
                        borderColor: Colors.blue + "33",
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 11,
                          color: Colors.blue,
                          fontWeight: "800",
                          marginBottom: 6,
                        }}
                      >
                        이전 기록 {suggestions[ei]!.date} · 누르면 입력
                      </Text>

                      <View
                        style={{
                          flexDirection: "row",
                          flexWrap: "wrap",
                          gap: 5,
                        }}
                      >
                        {suggestions[ei]!.sets.filter((s: any) => Number(s.reps) > 0 || Number(s.weight) > 0).map(
                          (prevSet: any, prevIdx: number) => (
                            <TouchableOpacity
                              key={`prev-${ei}-${prevIdx}`}
                              onPress={() => {
                                const u = [...exercises];
                                while (u[ei].sets.length <= prevIdx) {
                                  u[ei].sets.push({ weight: "", reps: "" });
                                }
                                u[ei].sets[prevIdx].weight = prevSet.weight
                                  ? String(prevSet.weight)
                                  : "";
                                u[ei].sets[prevIdx].reps = prevSet.reps
                                  ? String(prevSet.reps)
                                  : "";
                                setExercises(u);
                              }}
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                backgroundColor: "#fff",
                                borderRadius: 999,
                                paddingHorizontal: 9,
                                paddingVertical: 5,
                                borderWidth: 1,
                                borderColor: Colors.blue + "33",
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 11,
                                  color: Colors.blue,
                                  fontWeight: "900",
                                }}
                              >
                                {prevIdx + 1}
                              </Text>
                              <Text
                                style={{
                                  fontSize: 11,
                                  color: Colors.text,
                                  fontWeight: "800",
                                }}
                              >
                                {"  "}
                                {prevSet.weight ? `${prevSet.weight}kg × ` : ""}
                                {prevSet.reps}회
                              </Text>
                            </TouchableOpacity>
                          ),
                        )}
                      </View>
                    </View>
                  )}

                  {/* 트레이너 메모 */}
                  {suggestions[ei]?.trainerMemo && (
                    <View
                      style={{
                        marginTop: 8,
                        backgroundColor: Colors.green + "12",
                        borderRadius: 8,
                        paddingHorizontal: 10,
                        paddingVertical: 7,
                        borderWidth: 1,
                        borderColor: Colors.green + "33",
                        flexDirection: "column",
                      }}
                    >
                      <Text style={{ fontSize: 10, fontWeight: "800", color: Colors.green, marginBottom: 3 }}>트레이너 메모</Text>
                      <Text style={{ fontSize: 11, color: Colors.text }}>
                        {suggestions[ei]!.trainerMemo}
                      </Text>
                    </View>
                  )}

                  {/* 운동별 메모 */}
                  <TextInput
                    value={ex.memo}
                    onChangeText={(v) => {
                      const u = [...exercises];
                      u[ei].memo = v;
                      setExercises(u);
                    }}
                    placeholder="메모 (선택)"
                    placeholderTextColor={Colors.textPlaceholder}
                    style={{
                      marginTop: 6,
                      backgroundColor: Colors.bgSub,
                      borderWidth: 1,
                      borderColor: Colors.border,
                      borderRadius: 8,
                      paddingHorizontal: 9,
                      paddingVertical: 6,
                      fontSize: 12,
                      color: Colors.text,
                    }}
                  />
                </View>
              ))}

              <TouchableOpacity
                onPress={() =>
                  setExercises([
                    ...exercises,
                    {
                      name: "",
                      sets: [{ weight: "", reps: "" }],
                      memo: "",
                      isCardio: false,
                    },
                  ])
                }
                style={{
                  backgroundColor: Colors.blue + "12",
                  borderWidth: 1,
                  borderColor: Colors.blue + "33",
                  borderRadius: 12,
                  paddingVertical: 12,
                  alignItems: "center",
                  marginBottom: 12,
                }}
              >
                <Text
                  style={{
                    fontSize: 13,
                    color: Colors.blue,
                    fontWeight: "900",
                  }}
                >
                  + 운동 추가
                </Text>
              </TouchableOpacity>

              <View style={{ flexDirection: "row", gap: 10 }}>
                {!editingWorkoutId && (
                  <TouchableOpacity
                    onPress={async () => {
                      const draftKey = `personal_draft_${selectedDate}`;
                      const draft = {
                        exercises,
                        formDate: formDate ?? selectedDate,
                        personalBodyParts,
                        personalCondition,
                      };
                      await AsyncStorage.setItem(draftKey, JSON.stringify(draft));
                      Alert.alert("임시저장 완료", "나중에 이어서 작성할 수 있어요.", [
                        { text: "확인", onPress: () => resetPersonalForm(true) },
                      ]);
                    }}
                    style={{
                      flex: 1,
                      borderWidth: 1,
                      borderColor: Colors.blue,
                      borderRadius: 12,
                      padding: 14,
                      alignItems: "center",
                    }}
                  >
                    <Text style={{ fontSize: 14, fontWeight: "700", color: Colors.blue }}>
                      임시저장
                    </Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  onPress={savePersonalLog}
                  disabled={saving}
                  style={{
                    flex: editingWorkoutId ? undefined : 2,
                    backgroundColor: Colors.blue,
                    borderRadius: 12,
                    padding: 14,
                    alignItems: "center",
                    opacity: saving ? 0.6 : 1,
                    ...(editingWorkoutId ? { alignSelf: "stretch" as const, width: "100%" } : {}),
                  }}
                >
                  <Text
                    style={{ fontSize: 15, fontWeight: "900", color: "#fff" }}
                  >
                    {saving
                      ? "저장 중..."
                      : editingWorkoutId
                        ? "개인운동 수정 완료"
                        : "개인운동 등록"}
                  </Text>
                </TouchableOpacity>
              </View>
            </ScrollView>
          </KeyboardAvoidingView>
        </Animated.View>
      )}

      {/* ⋮ 오른쪽 슬라이드 메뉴 */}
      {memberMoreDropdownVisible && (
        <Animated.View
          style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0, zIndex: 999, transform: [{ translateX: menuSlideAnim }] }}
        >
          <View style={{ flex: 1, backgroundColor: "#F2F2F7", paddingTop: insets.top }}>
            <View style={{ flexDirection: "row", alignItems: "center", height: 52, paddingHorizontal: 16 }}>
              <TouchableOpacity onPress={closeMenuPanel} style={{ paddingRight: 16, paddingVertical: 8 }}>
                <Text style={{ fontSize: 28, color: Colors.green, lineHeight: 32 }}>‹</Text>
              </TouchableOpacity>
              <View style={{ flex: 1 }} />
            </View>
            <View style={{ alignItems: "center", paddingVertical: 24 }}>
              <View
                style={{
                  width: 72,
                  height: 72,
                  borderRadius: 36,
                  backgroundColor: Colors.green + "33",
                  alignItems: "center",
                  justifyContent: "center",
                  marginBottom: 10,
                }}
              >
                <Text style={{ fontSize: 28, fontWeight: "700", color: Colors.green }}>
                  {(myName || "?")[0]}
                </Text>
              </View>
              <Text style={{ fontSize: 18, fontWeight: "700", color: "#1C1F23" }}>{myName}</Text>
            </View>
            <View style={{ backgroundColor: "#FFFFFF", borderRadius: 12, marginHorizontal: 16, marginTop: 16, overflow: "hidden" }}>
              <TouchableOpacity
                onPress={() => {
                  closeMenuPanel();
                  setTimeout(() => openHistoryModal(), 260);
                }}
                style={{ height: 54, flexDirection: "row", alignItems: "center", paddingHorizontal: 16 }}
              >
                <Text style={{ fontSize: 15, color: "#1C1F23", flex: 1 }}>전체 운동 기록</Text>
                <Text style={{ fontSize: 18, color: "#C7C7CC" }}>›</Text>
              </TouchableOpacity>
              <View style={{ height: 0.5, backgroundColor: "#E5E5EA", marginLeft: 16 }} />
              <TouchableOpacity
                onPress={() => {
                  closeMenuPanel();
                  setTimeout(() => openMediaPanel(), 260);
                }}
                style={{ height: 54, flexDirection: "row", alignItems: "center", paddingHorizontal: 16 }}
              >
                <Text style={{ fontSize: 15, color: "#1C1F23", flex: 1 }}>사진·영상</Text>
                <Text style={{ fontSize: 18, color: "#C7C7CC" }}>›</Text>
              </TouchableOpacity>
              <View style={{ height: 0.5, backgroundColor: "#E5E5EA", marginLeft: 16 }} />
              <TouchableOpacity
                onPress={() => {
                  closeMenuPanel();
                  if (dayPt.length === 0 && dayFitLogs.length === 0) {
                    setTimeout(() => Alert.alert("운동 인증", "선택한 날짜에 운동 기록이 없어요."), 260);
                    return;
                  }
                  setTimeout(() => setOuwanVisible(true), 260);
                }}
                style={{ height: 54, flexDirection: "row", alignItems: "center", paddingHorizontal: 16 }}
              >
                <Text style={{ fontSize: 15, color: "#1C1F23", flex: 1 }}>오늘 운동 인증하기</Text>
                <Text style={{ fontSize: 18, color: "#C7C7CC" }}>›</Text>
              </TouchableOpacity>
            </View>
          </View>
        </Animated.View>
      )}

      {/* 사진·영상 갤러리 */}
      {showMemberMediaGallery && (
      <Animated.View style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0, zIndex: 997, transform: [{ translateX: mediaSlideAnim }] }}>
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
              onPress={closeMediaPanel}
              style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
            >
              <Text style={{ fontSize: 28, color: Colors.green, lineHeight: 32 }}>‹</Text>
            </TouchableOpacity>
            <Text style={{ fontSize: 19, fontWeight: "700", letterSpacing: -0.4 }}>사진·영상</Text>
          </View>
          {renderMediaGrid(historyAllLogs, (item) => {
            closeMediaPanel();
            setTimeout(() => {
              setMediaGallery([{ id: 0, publicId: "", url: item.url, mediaType: item.mediaType as "IMAGE" | "VIDEO" }]);
              setMediaGalleryIndex(0);
            }, 250);
          })}
        </View>
      </Animated.View>
      )}

      {/* ══════════════════════════════════
          전체보기 슬라이드 패널
      ══════════════════════════════════ */}
      {showHistoryModal && (
      <Animated.View style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0, zIndex: 998, transform: [{ translateX: historySlideAnim }] }}>
        <View style={{ flex: 1, backgroundColor: Colors.bg ?? "#f5f5f5", paddingTop: insets.top }}>
            {/* 헤더 */}
            <View
              style={{
                height: 52,
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 4,
                backgroundColor: "#fff",
                borderBottomWidth: 1,
                borderBottomColor: Colors.border,
              }}
            >
              <TouchableOpacity
                onPress={closeHistoryPanel}
                style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
              >
                <Text style={{ fontSize: 28, color: Colors.green, lineHeight: 32 }}>‹</Text>
              </TouchableOpacity>
              <Text style={{ fontSize: 19, fontWeight: "700", letterSpacing: -0.4, color: Colors.text }}>전체 운동 기록</Text>
            </View>

            {/* 탭: 날짜별 / 운동별 / PT / 개인운동 / 사진영상 */}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 0, backgroundColor: "#fff", borderBottomWidth: 1, borderBottomColor: Colors.border }} contentContainerStyle={{ paddingHorizontal: 8 }}>
              <View style={{ flexDirection: "row" }}>
              {(["date", "exercise"] as const).map((tab) => {
                const isActive = historyTab === tab as any;
                return (
                  <TouchableOpacity
                    key={tab}
                    onPress={() => {
                      setHistoryTab(tab as any);
                      setHistorySelectedExercise(null);
                    }}
                    style={{
                      paddingHorizontal: 14,
                      paddingVertical: 12,
                      alignItems: "center",
                      borderBottomWidth: 2,
                      borderBottomColor: isActive ? Colors.green : "transparent",
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 14,
                        fontWeight: "800",
                        color: isActive ? Colors.green : Colors.textMuted,
                      }}
                    >
                      {tab === "date" ? "날짜별" : "운동별"}
                    </Text>
                  </TouchableOpacity>
                );
              })}
              </View>
            </ScrollView>

            {/* ── 날짜별 탭 (컴팩트 목록) ── */}
            {historyTab === "date" && (() => {
              const isPtLog = (l: any) => ["PT", "OT"].includes(String(l.workoutType ?? "").toUpperCase());
              const base = [...historyAllLogs].sort((a: any, b: any) => String(b.date).localeCompare(String(a.date)));
              const ptCount = base.filter(isPtLog).length;
              const filtered = base.filter((l: any) =>
                historyDateFilter === "ALL" ? true : historyDateFilter === "PT" ? isPtLog(l) : !isPtLog(l),
              );
              const WD = ["일", "월", "화", "수", "목", "금", "토"];
              const months: { month: string; label: string; logs: any[] }[] = [];
              filtered.forEach((l: any) => {
                const date = String(l.date).slice(0, 10);
                const month = date.slice(0, 7);
                const last = months[months.length - 1];
                if (last && last.month === month) last.logs.push(l);
                else months.push({ month, label: `${month.slice(0, 4)}년 ${Number(month.slice(5, 7))}월`, logs: [l] });
              });
              const setLine = (ex: any) => {
                const sets = (ex.sets ?? []).filter((x: any) => Number(x.reps) > 0 || Number(x.weight) > 0);
                return sets.map((x: any) => (Number(x.weight) > 0 ? `${x.weight}×${x.reps}` : `${x.reps}회`)).join("  ·  ");
              };
              const chips: { key: "ALL" | "PT" | "PERSONAL"; label: string; count: number }[] = [
                { key: "ALL", label: "전체", count: base.length },
                { key: "PT", label: "PT 수업", count: ptCount },
                { key: "PERSONAL", label: "개인운동", count: base.length - ptCount },
              ];
              return (
                <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 14, paddingTop: 12, paddingBottom: 40 }}>
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    {chips.map((c) => {
                      const active = historyDateFilter === c.key;
                      return (
                        <TouchableOpacity
                          key={c.key}
                          onPress={() => setHistoryDateFilter(c.key)}
                          style={{
                            paddingHorizontal: 13,
                            paddingVertical: 6,
                            borderRadius: 999,
                            backgroundColor: active ? Colors.green : Colors.bgSub,
                            borderWidth: 1,
                            borderColor: active ? Colors.green : Colors.border,
                          }}
                        >
                          <Text style={{ fontSize: 12, fontWeight: "700", color: active ? "#fff" : Colors.textSub }}>
                            {c.label} {c.count}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                  {months.length === 0 ? (
                    <View style={{ alignItems: "center", paddingVertical: 60 }}>
                      <Text style={{ fontSize: 14, color: Colors.textMuted }}>운동 기록이 없어요</Text>
                    </View>
                  ) : (
                    months.map((m) => {
                      const closed = !!historyClosedMonths[m.month];
                      return (
                        <View key={m.month}>
                          <TouchableOpacity
                            onPress={() => setHistoryClosedMonths((p) => ({ ...p, [m.month]: !p[m.month] }))}
                            style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: 16, paddingBottom: 8 }}
                          >
                            <Text style={{ fontSize: 14, fontWeight: "800", color: Colors.text }}>{m.label}</Text>
                            <Text style={{ fontSize: 12, color: Colors.textMuted }}>
                              {m.logs.length}회 {closed ? "▸" : "▾"}
                            </Text>
                          </TouchableOpacity>
                          {!closed &&
                            m.logs.map((log: any, idx: number) => {
                              const date = String(log.date).slice(0, 10);
                              const key = `${log.workoutId ?? date}-${log.workoutType}-${idx}`;
                              const pt = isPtLog(log);
                              const color = pt ? Colors.green : Colors.blue;
                              const open = !!historyOpenKeys[key];
                              const wd = WD[new Date(`${date}T00:00:00`).getDay()];
                              const parts = String(log.painPoints ?? "").split(",").map((x: string) => x.trim()).filter(Boolean);
                              const exs = (log.exercises ?? []) as any[];
                              return (
                                <View key={key} style={{ flexDirection: "row", gap: 10, marginBottom: 8 }}>
                                  <View style={{ width: 32, alignItems: "center", paddingTop: 8 }}>
                                    <Text style={{ fontSize: 16, fontWeight: "900", color: Colors.text, lineHeight: 18 }}>{Number(date.slice(8, 10))}</Text>
                                    <Text style={{ fontSize: 10, color: Colors.textMuted }}>{wd}</Text>
                                  </View>
                                  {open ? (
                                    <View style={{ flex: 1, minWidth: 0 }}>
                                      {renderWorkoutCard(log, color, pt ? "PT 수업 완료" : "개인 운동")}
                                      <TouchableOpacity
                                        onPress={() => setHistoryOpenKeys((p) => ({ ...p, [key]: false }))}
                                        style={{ alignSelf: "flex-end", marginTop: -6, marginBottom: 6, padding: 4 }}
                                      >
                                        <Text style={{ fontSize: 12, fontWeight: "700", color: Colors.textMuted }}>접기 ▴</Text>
                                      </TouchableOpacity>
                                    </View>
                                  ) : (
                                    <TouchableOpacity
                                      activeOpacity={0.7}
                                      onPress={() => setHistoryOpenKeys((p) => ({ ...p, [key]: true }))}
                                      style={{
                                        flex: 1,
                                        minWidth: 0,
                                        borderWidth: 1,
                                        borderColor: Colors.border,
                                        borderRadius: 14,
                                        paddingHorizontal: 12,
                                        paddingVertical: 10,
                                        backgroundColor: "#fff",
                                      }}
                                    >
                                      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 5, marginBottom: 6 }}>
                                        <View style={{ backgroundColor: color + "18", borderRadius: 99, paddingHorizontal: 8, paddingVertical: 2 }}>
                                          <Text style={{ fontSize: 11, fontWeight: "800", color }}>{pt ? "PT" : "개인"}</Text>
                                        </View>
                                        {parts.map((part) => (
                                          <View key={part} style={{ backgroundColor: Colors.bgSub, borderRadius: 99, paddingHorizontal: 8, paddingVertical: 2 }}>
                                            <Text style={{ fontSize: 11, fontWeight: "600", color: Colors.textSub }}>{part}</Text>
                                          </View>
                                        ))}
                                        <Text style={{ fontSize: 11, color: Colors.textPlaceholder, marginLeft: "auto" }}>›</Text>
                                      </View>
                                      {exs.map((ex: any, i: number) => {
                                        const rawMemo = String(ex.memo ?? "");
                                        const isCardio = rawMemo.startsWith("##CARDIO##");
                                        const sets = (ex.sets ?? []).filter((x: any) => Number(x.reps) > 0 || Number(x.weight) > 0);
                                        return (
                                          <View key={i} style={{ paddingVertical: 5, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: Colors.bgSub }}>
                                            <Text style={{ fontSize: 13, fontWeight: "800", color: Colors.text, marginBottom: 4 }} numberOfLines={1}>
                                              {ex.name}
                                            </Text>
                                            {isCardio ? (
                                              <Text style={{ fontSize: 12, color: Colors.textSub }}>{rawMemo.replace("##CARDIO##", "").trim()}</Text>
                                            ) : (
                                              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                                                {sets.map((x: any, si: number) => (
                                                  <View key={si} style={{ backgroundColor: Colors.bgSub, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4, alignItems: "center", minWidth: 62 }}>
                                                    <Text style={{ fontSize: 9, color: Colors.textMuted }}>{si + 1}세트</Text>
                                                    <Text style={{ fontSize: 12, fontWeight: "800", color }}>
                                                      {Number(x.weight) > 0 ? `${x.weight}kg × ${x.reps}` : `${x.reps}회`}
                                                    </Text>
                                                  </View>
                                                ))}
                                              </View>
                                            )}
                                          </View>
                                        );
                                      })}
                                      {log.feedback ? (
                                        <Text style={{ fontSize: 11, color: "#92400E", marginTop: 6 }} numberOfLines={1}>
                                          피드백 · {log.feedback}
                                        </Text>
                                      ) : null}
                                    </TouchableOpacity>
                                  )}
                                </View>
                              );
                            })}
                        </View>
                      );
                    })
                  )}
                </ScrollView>
              );
            })()}

            {/* ── 운동별 탭 ── */}
            {historyTab === "exercise" && (
              <View style={{ flex: 1 }}>
                {/* 운동 선택 전: 드롭다운 검색 + 리스트 */}
                {!historySelectedExercise && (
                  <View style={{ flex: 1 }}>
                    {/* 바깥 터치 시 드롭다운 닫기 */}
                    {historyExDropOpen && (
                      <TouchableOpacity
                        activeOpacity={1}
                        onPress={() => {
                          Keyboard.dismiss();
                          setHistoryExDropOpen(false);
                          setHistoryExerciseSearch("");
                        }}
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          right: 0,
                          bottom: 0,
                          zIndex: 5,
                        }}
                      />
                    )}

                    {/* 드롭다운 트리거 + 플로팅 패널 */}
                    <View
                      style={{
                        paddingHorizontal: 16,
                        paddingTop: 12,
                        paddingBottom: 8,
                        zIndex: 10,
                      }}
                    >
                      <TouchableOpacity
                        activeOpacity={1}
                        onPress={() => setHistoryExDropOpen((prev) => !prev)}
                        onLayout={(e) =>
                          setHistoryExSelectorH(e.nativeEvent.layout.height)
                        }
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          backgroundColor: "#fff",
                          borderWidth: 1,
                          borderColor: historyExDropOpen
                            ? Colors.blue
                            : Colors.border,
                          borderRadius: 10,
                          paddingHorizontal: 14,
                          paddingVertical: 11,
                          gap: 8,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 14,
                            color: Colors.textPlaceholder,
                            flex: 1,
                          }}
                        >
                          운동 이름으로 검색
                        </Text>
                        <Text style={{ fontSize: 11, color: Colors.textMuted }}>
                          {historyExDropOpen ? "▲" : "▼"}
                        </Text>
                      </TouchableOpacity>

                      {/* 플로팅 드롭다운 */}
                      {historyExDropOpen && (
                        <View
                          style={{
                            position: "absolute",
                            top: historyExSelectorH + 12,
                            left: 16,
                            right: 16,
                            zIndex: 20,
                            borderWidth: 1,
                            borderColor: Colors.border,
                            borderRadius: 12,
                            backgroundColor: "#fff",
                            overflow: "hidden",
                            maxHeight: 320,
                            shadowColor: "#000",
                            shadowOpacity: 0.1,
                            shadowRadius: 10,
                            shadowOffset: { width: 0, height: 4 },
                            elevation: 8,
                          }}
                        >
                          <View
                            style={{
                              paddingHorizontal: 12,
                              paddingVertical: 8,
                              borderBottomWidth: 1,
                              borderBottomColor: Colors.border,
                            }}
                          >
                            <TextInput
                              value={historyExerciseSearch}
                              onChangeText={setHistoryExerciseSearch}
                              placeholder="운동명 검색"
                              placeholderTextColor={Colors.textPlaceholder}
                              autoFocus
                              style={{
                                backgroundColor: Colors.bgSub,
                                borderRadius: 8,
                                paddingHorizontal: 12,
                                paddingVertical: 7,
                                fontSize: 13,
                                color: Colors.text,
                              }}
                            />
                          </View>
                          <ScrollView
                            showsVerticalScrollIndicator={false}
                            keyboardShouldPersistTaps="always"
                          >
                            {(() => {
                              const q = historyExerciseSearch
                                .trim()
                                .toLowerCase();
                              const filtered = q
                                ? historyExerciseList.filter(({ name }) =>
                                    name.toLowerCase().includes(q),
                                  )
                                : historyExerciseList;
                              if (filtered.length === 0) {
                                return (
                                  <View
                                    style={{
                                      alignItems: "center",
                                      paddingVertical: 20,
                                    }}
                                  >
                                    <Text
                                      style={{
                                        fontSize: 13,
                                        color: Colors.textMuted,
                                      }}
                                    >
                                      {q
                                        ? `"${historyExerciseSearch}" 결과 없음`
                                        : "아직 운동 기록이 없어요"}
                                    </Text>
                                  </View>
                                );
                              }
                              return filtered.map(({ name, count }, idx) => (
                                <TouchableOpacity
                                  key={name}
                                  onPress={() => {
                                    Keyboard.dismiss();
                                    setHistoryExDropOpen(false);
                                    setHistoryExerciseSearch("");
                                    selectExerciseHistory(name);
                                  }}
                                  style={{
                                    flexDirection: "row",
                                    justifyContent: "space-between",
                                    alignItems: "center",
                                    paddingHorizontal: 14,
                                    paddingVertical: 12,
                                    backgroundColor: "#fff",
                                    borderBottomWidth:
                                      idx < filtered.length - 1 ? 1 : 0,
                                    borderBottomColor: Colors.border,
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontSize: 14,
                                      fontWeight: "500",
                                      color: Colors.text,
                                    }}
                                  >
                                    {name}
                                  </Text>
                                  <Text
                                    style={{
                                      fontSize: 12,
                                      color: Colors.textMuted,
                                    }}
                                  >
                                    총 {count}회
                                  </Text>
                                </TouchableOpacity>
                              ));
                            })()}
                          </ScrollView>
                        </View>
                      )}
                    </View>

                    {/* 운동 목록 (항상 표시) */}
                    <ScrollView
                      style={{ flex: 1 }}
                      keyboardShouldPersistTaps="handled"
                      showsVerticalScrollIndicator={false}
                    >
                      {historyExerciseList.length === 0 ? (
                        <View
                          style={{ alignItems: "center", paddingVertical: 40 }}
                        >
                          <Text
                            style={{ fontSize: 14, color: Colors.textMuted }}
                          >
                            아직 운동 기록이 없어요
                          </Text>
                        </View>
                      ) : (
                        historyExerciseList.map(({ name, count }) => (
                          <TouchableOpacity
                            key={name}
                            onPress={() => {
                              Keyboard.dismiss();
                              selectExerciseHistory(name);
                            }}
                            style={{
                              flexDirection: "row",
                              justifyContent: "space-between",
                              alignItems: "center",
                              paddingHorizontal: 20,
                              paddingVertical: 14,
                              backgroundColor: "#fff",
                              borderBottomWidth: 1,
                              borderBottomColor: Colors.border,
                            }}
                          >
                            <View>
                              <Text
                                style={{
                                  fontSize: 15,
                                  fontWeight: "700",
                                  color: Colors.text,
                                }}
                              >
                                {name}
                              </Text>
                              <Text
                                style={{
                                  fontSize: 12,
                                  color: Colors.textMuted,
                                  marginTop: 2,
                                }}
                              >
                                총 {count}회 기록
                              </Text>
                            </View>
                            <Text
                              style={{
                                fontSize: 20,
                                color: Colors.textMuted,
                                fontWeight: "300",
                              }}
                            >
                              ›
                            </Text>
                          </TouchableOpacity>
                        ))
                      )}
                    </ScrollView>
                  </View>
                )}

                {/* 운동 선택 후: 뒤로가기 + 날짜별 기록 */}
                {historySelectedExercise && (
                  <View style={{ flex: 1 }}>
                    {/* 헤더: 뒤로가기 + 운동명 + 총 기록 수 */}
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        paddingHorizontal: 16,
                        paddingVertical: 12,
                        borderBottomWidth: 1,
                        borderBottomColor: Colors.border,
                        backgroundColor: "#fff",
                        gap: 8,
                      }}
                    >
                      <TouchableOpacity
                        onPress={() => {
                          setHistorySelectedExercise(null);
                          setHistoryExerciseLogs([]);
                        }}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 2,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 16,
                            color: Colors.blue,
                            fontWeight: "700",
                          }}
                        >
                          ‹
                        </Text>
                        <Text
                          style={{
                            fontSize: 14,
                            color: Colors.blue,
                            fontWeight: "700",
                          }}
                        >
                          {historySelectedExercise}
                        </Text>
                      </TouchableOpacity>
                      <Text style={{ fontSize: 13, color: Colors.textMuted }}>
                        전체 기록 {historyExerciseLogs.length}회
                      </Text>
                    </View>

                    <ScrollView
                      style={{ flex: 1 }}
                      contentContainerStyle={{
                        paddingHorizontal: 16,
                        paddingTop: 12,
                        paddingBottom: 24,
                      }}
                    >
                      {historyExerciseLogs.length === 0 && (
                        <View
                          style={{ alignItems: "center", paddingVertical: 40 }}
                        >
                          <Text
                            style={{ fontSize: 14, color: Colors.textMuted }}
                          >
                            기록이 없어요
                          </Text>
                        </View>
                      )}
                      {historyExerciseLogs.map((item, idx) => {
                        const maxWeight = item.sets.reduce((max, s) => {
                          const w = parseFloat(String(s.weight ?? "0")) || 0;
                          return w > max ? w : max;
                        }, 0);
                        return (
                          <View
                            key={idx}
                            style={{
                              backgroundColor: "#fff",
                              borderRadius: 12,
                              padding: 14,
                              marginBottom: 10,
                              borderWidth: 1,
                              borderColor: Colors.border,
                            }}
                          >
                            {/* 날짜 + PT/개인 뱃지 + 최고 중량 */}
                            <View
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "space-between",
                                marginBottom: 10,
                              }}
                            >
                              <View
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 8,
                                }}
                              >
                                <Text
                                  style={{
                                    fontSize: 13,
                                    fontWeight: "800",
                                    color: Colors.blue,
                                  }}
                                >
                                  {item.date}
                                </Text>
                                <View
                                  style={{
                                    backgroundColor:
                                      item.workoutType === "PT"
                                        ? Colors.green + "18"
                                        : Colors.blue + "12",
                                    borderRadius: 6,
                                    paddingHorizontal: 7,
                                    paddingVertical: 2,
                                    borderWidth: 1,
                                    borderColor:
                                      item.workoutType === "PT"
                                        ? Colors.green + "44"
                                        : Colors.blue + "33",
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontSize: 10,
                                      fontWeight: "700",
                                      color:
                                        item.workoutType === "PT"
                                          ? Colors.green
                                          : Colors.blue,
                                    }}
                                  >
                                    {item.workoutType === "PT" ? "PT" : "개인"}
                                  </Text>
                                </View>
                              </View>
                              {maxWeight > 0 && (
                                <View
                                  style={{
                                    backgroundColor: Colors.blue + "12",
                                    borderRadius: 999,
                                    paddingHorizontal: 10,
                                    paddingVertical: 3,
                                    borderWidth: 1,
                                    borderColor: Colors.blue + "33",
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontSize: 11,
                                      fontWeight: "700",
                                      color: Colors.blue,
                                    }}
                                  >
                                    최고 {maxWeight}kg
                                  </Text>
                                </View>
                              )}
                            </View>
                            {/* 세트 태그 */}
                            <View
                              style={{
                                flexDirection: "row",
                                flexWrap: "wrap",
                                gap: 6,
                              }}
                            >
                              {item.sets.map((set, si) => (
                                <View
                                  key={si}
                                  style={{
                                    backgroundColor: Colors.bgSub,
                                    borderRadius: 8,
                                    paddingHorizontal: 10,
                                    paddingVertical: 5,
                                    borderWidth: 1,
                                    borderColor: Colors.border,
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontSize: 12,
                                      fontWeight: "600",
                                      color: Colors.textSub,
                                    }}
                                  >
                                    {si + 1}세트{" "}
                                    {set.weight ? `${set.weight}kg × ` : ""}
                                    {set.reps}회
                                  </Text>
                                </View>
                              ))}
                            </View>
                            {(item as any).feedback ? (
                              <View
                                style={{
                                  marginTop: 10,
                                  paddingTop: 10,
                                  borderTopWidth: 1,
                                  borderTopColor: Colors.border,
                                  backgroundColor: "#fffbf0",
                                  borderRadius: 8,
                                  padding: 8,
                                }}
                              >
                                <Text style={{ fontSize: 11, fontWeight: "800", color: "#8a6500", marginBottom: 2 }}>
                                  💬 트레이너 피드백
                                </Text>
                                <Text style={{ fontSize: 12, color: "#5a4200", lineHeight: 18 }}>
                                  {(item as any).feedback}
                                </Text>
                              </View>
                            ) : null}
                          </View>
                        );
                      })}
                    </ScrollView>
                  </View>
                )}
              </View>
            )}

        </View>
      </Animated.View>
      )}


      {/* 갤러리 뷰어 모달 */}
      <Modal visible={mediaGallery.length > 0} transparent animationType="fade">
        <View style={{ flex: 1, backgroundColor: "#000" }}>
          {/* 헤더 */}
          <View
            style={{
              position: "absolute",
              top: 52,
              left: 0,
              right: 0,
              zIndex: 10,
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              paddingHorizontal: 20,
            }}
          >
            <Text
              style={{
                color: "#fff",
                fontSize: 14,
                fontWeight: "700",
                opacity: 0.8,
              }}
            >
              {mediaGalleryIndex + 1} / {mediaGallery.length}
            </Text>
            <TouchableOpacity
              onPress={() => setMediaGallery([])}
              style={{ padding: 8 }}
            >
              <Text style={{ color: "#fff", fontSize: 22, fontWeight: "700" }}>
                ✕
              </Text>
            </TouchableOpacity>
          </View>

          {/* 스와이프 영역 */}
          <ScrollView
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            onMomentumScrollEnd={(e) => {
              const idx = Math.round(e.nativeEvent.contentOffset.x / SCREEN_W);
              setMediaGalleryIndex(idx);
            }}
            style={{ flex: 1 }}
          >
            {mediaGallery.map((media, idx) => (
              <View
                key={idx}
                style={{
                  width: SCREEN_W,
                  flex: 1,
                  justifyContent: "center",
                  alignItems: "center",
                }}
              >
                {media.mediaType === "IMAGE" ? (
                  <ScrollView
                    style={{ width: SCREEN_W, height: SCREEN_H }}
                    contentContainerStyle={{
                      flex: 1,
                      justifyContent: "center",
                      alignItems: "center",
                    }}
                    maximumZoomScale={4}
                    minimumZoomScale={1}
                    showsHorizontalScrollIndicator={false}
                    showsVerticalScrollIndicator={false}
                    centerContent
                  >
                    <Image
                      source={{ uri: media.url }}
                      style={{ width: SCREEN_W, height: SCREEN_H }}
                      resizeMode="contain"
                    />
                  </ScrollView>
                ) : idx === mediaGalleryIndex ? (
                  <Video
                    source={{ uri: media.url }}
                    style={{ width: SCREEN_W, height: SCREEN_H * 0.7 }}
                    resizeMode={ResizeMode.CONTAIN}
                    useNativeControls
                    shouldPlay={false}
                    onError={() => {}}
                  />
                ) : null}
              </View>
            ))}
          </ScrollView>

          {/* 인디케이터 dots */}
          {mediaGallery.length > 1 && (
            <View
              style={{
                flexDirection: "row",
                justifyContent: "center",
                gap: 6,
                paddingVertical: 12,
              }}
            >
              {mediaGallery.map((_, i) => (
                <View
                  key={i}
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 3,
                    backgroundColor:
                      i === mediaGalleryIndex
                        ? "#fff"
                        : "rgba(255,255,255,0.3)",
                  }}
                />
              ))}
            </View>
          )}

          {/* 저장 버튼 */}
          <TouchableOpacity
            onPress={() =>
              saveMediaToDevice(mediaGallery[mediaGalleryIndex]?.url)
            }
            disabled={mediaSaving}
            style={{
              marginHorizontal: 20,
              marginBottom: 40,
              paddingVertical: 14,
              borderRadius: 12,
              backgroundColor: mediaSaving
                ? "rgba(255,255,255,0.1)"
                : "rgba(255,255,255,0.18)",
              alignItems: "center",
            }}
          >
            <Text style={{ color: "#fff", fontWeight: "700", fontSize: 14 }}>
              {mediaSaving ? "저장 중..." : "갤러리에 저장"}
            </Text>
          </TouchableOpacity>
        </View>
      </Modal>
    </>
  );
}
