-- 简易定时器（VHDL）：演示行级正则解析
library ieee;
use ieee.std_logic_1164.all;

entity timer is
    port (
        clk   : in  std_logic;
        rst_n : in  std_logic;
        tick  : out std_logic
    );
end entity timer;

architecture rtl of timer is
    -- 显式 component 声明：示例中把 prescaler 当作黑盒，同时保证 QuestaSim vcom 可编译。
    component prescaler is
        port (
            clk_in  : in  std_logic;
            rst_n   : in  std_logic;
            clk_out : out std_logic
        );
    end component;

    signal count : integer range 0 to 99;
begin
    -- 实例化一个预分频 component（黑盒，演示 VHDL 实例化提取）
    u_prescaler : prescaler
        port map (
            clk_in  => clk,
            rst_n   => rst_n,
            clk_out => tick
        );

    process(clk, rst_n)
    begin
        if rst_n = '0' then
            count <= 0;
        elsif rising_edge(clk) then
            count <= count + 1;
        end if;
    end process;
end architecture rtl;
