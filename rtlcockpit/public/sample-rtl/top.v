// 示例工程顶层：两个时钟域（clk / clk_slow），一棵复位树
module top (
    input  wire       clk,
    input  wire       rst_n,
    input  wire [7:0] din,
    output wire [7:0] dout
);
    wire       clk_slow;
    wire [7:0] alu_out;
    wire [7:0] adder_out;
    wire [7:0] fifo_out;

    clk_div u_clk_div (
        .clk_in  (clk),
        .rst_n   (rst_n),
        .clk_out (clk_slow)
    );

    alu u_alu (
        .clk   (clk),
        .rst_n (rst_n),
        .a     (din),
        .b     (8'd1),
        .y     (alu_out)
    );

    adder u_adder_1 (
        .clk   (clk),
        .rst_n (rst_n),
        .a     (alu_out),
        .b     (8'd2),
        .sum   (adder_out)
    );

    cdc_sync u_cdc_sync (
        .src_clk (clk),
        .dst_clk (clk_slow),
        .rst_n   (rst_n),
        .din     (adder_out),
        .dout    (fifo_in)
    );

    fifo u_fifo (
        .clk   (clk_slow),
        .rst_n (rst_n),
        .din   (fifo_in),
        .dout  (fifo_out)
    );

    // VHDL 模块混入
    timer u_timer (
        .clk   (clk_slow),
        .rst_n (rst_n),
        .tick  (tick_1hz)
    );

    // 循环引用测试：node_a -> node_b -> node_a
    node_a u_ring_a (
        .clk (clk),
        .din (fifo_out),
        .dout (dout)
    );

    // TODO: 顶层还差输出寄存级
endmodule
