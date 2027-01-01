import React, { useState } from "react";
import { Modal, Text, TouchableOpacity, View } from "react-native";
import { Colors } from "../constants/Colors";

const pad = (n: number) => String(n).padStart(2, "0");
const toKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

type Props = { value: string; onChange: (date: string) => void };

// 운동일지 작성/수정 화면의 날짜 선택 (value: YYYY-MM-DD)
export default function LogDateField({ value, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(new Date());

  const todayKey = toKey(new Date());
  const year = month.getFullYear();
  const m = month.getMonth();
  const blanks = (new Date(year, m, 1).getDay() + 6) % 7; // 월요일 시작
  const days = new Date(year, m + 1, 0).getDate();
  const cells = [
    ...Array<null>(blanks).fill(null),
    ...Array.from({ length: days }, (_, i) => toKey(new Date(year, m, i + 1))),
  ];

  const move = (diff: number) => setMonth(new Date(year, m + diff, 1));

  return (
    <>
      <TouchableOpacity
        onPress={() => {
          setMonth(new Date(`${value}T00:00:00`));
          setOpen(true);
        }}
        style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: Colors.green + "55", backgroundColor: Colors.greenLight }}
      >
        <Text style={{ fontSize: 13, fontWeight: "700", color: Colors.green }}>{value} ▾</Text>
      </TouchableOpacity>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <TouchableOpacity
          activeOpacity={1}
          onPress={() => setOpen(false)}
          style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.4)", justifyContent: "center", padding: 24 }}
        >
          <TouchableOpacity activeOpacity={1} style={{ backgroundColor: "#fff", borderRadius: 20, padding: 16 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
              <TouchableOpacity onPress={() => move(-1)} style={{ paddingHorizontal: 16 }}>
                <Text style={{ fontSize: 26, color: Colors.green }}>‹</Text>
              </TouchableOpacity>
              <Text style={{ fontSize: 16, fontWeight: "800", color: Colors.text }}>{year}년 {m + 1}월</Text>
              <TouchableOpacity onPress={() => move(1)} style={{ paddingHorizontal: 16 }}>
                <Text style={{ fontSize: 26, color: Colors.green }}>›</Text>
              </TouchableOpacity>
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
              {["월", "화", "수", "목", "금", "토", "일"].map((w) => (
                <Text key={w} style={{ width: "14.28%", textAlign: "center", fontSize: 12, color: Colors.textMuted, marginBottom: 6 }}>{w}</Text>
              ))}
              {cells.map((key, i) => {
                const selected = key === value;
                const future = key !== null && key > todayKey;
                return (
                  <TouchableOpacity
                    key={key ?? `blank-${i}`}
                    disabled={!key || future}
                    onPress={() => {
                      onChange(key!);
                      setOpen(false);
                    }}
                    style={{ width: "14.28%", height: 40, alignItems: "center", justifyContent: "center", borderRadius: 12, backgroundColor: selected ? Colors.green : "transparent" }}
                  >
                    <Text style={{ fontSize: 14, fontWeight: selected ? "800" : "500", color: selected ? "#fff" : future ? "#C4C8CF" : Colors.text }}>
                      {key ? Number(key.slice(8)) : ""}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>
    </>
  );
}
