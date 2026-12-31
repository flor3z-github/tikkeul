-- 20261230060000_holidays_2027.sql
-- 2027 Korean public holidays (annual refresh of public.holidays).
--
-- Source: 우주항공청 「2027년 월력요항」 (2026-06-29) and
-- 「관공서의 공휴일에 관한 규정」 (대통령령 제36290호, 2026-04-30).
-- 2027 has 24 holidays besides Sundays. 2027-01-01 is already seeded by
-- 20260512100047_holidays.sql, so this file adds the other 23.
--
-- New since the 2026 seed: 노동절(5/1) and 제헌절(7/17) are public holidays
-- from 2026 on, and both get a substitute day.
-- 대체공휴일 verified against weekday: 설날 2/7=Sun→2/9, 5/1=Sat→5/3,
-- 7/17=Sat→7/19, 8/15=Sun→8/16, 10/3=Sun→10/4, 10/9=Sat→10/11,
-- 12/25=Sat→12/27. 현충일(6/6=Sun) has NO substitute.
-- 12/3 국민주권의 날 is a commemorative day, not a public holiday.
insert into public.holidays (d, name) values
  ('2027-02-06', '설날 연휴'),
  ('2027-02-07', '설날'),
  ('2027-02-08', '설날 연휴'),
  ('2027-02-09', '설날 대체공휴일'),
  ('2027-03-01', '삼일절'),
  ('2027-05-01', '노동절'),
  ('2027-05-03', '노동절 대체공휴일'),
  ('2027-05-05', '어린이날'),
  ('2027-05-13', '부처님오신날'),
  ('2027-06-06', '현충일'),
  ('2027-07-17', '제헌절'),
  ('2027-07-19', '제헌절 대체공휴일'),
  ('2027-08-15', '광복절'),
  ('2027-08-16', '광복절 대체공휴일'),
  ('2027-09-14', '추석 연휴'),
  ('2027-09-15', '추석'),
  ('2027-09-16', '추석 연휴'),
  ('2027-10-03', '개천절'),
  ('2027-10-04', '개천절 대체공휴일'),
  ('2027-10-09', '한글날'),
  ('2027-10-11', '한글날 대체공휴일'),
  ('2027-12-25', '성탄절'),
  ('2027-12-27', '성탄절 대체공휴일')
on conflict (d) do nothing;
