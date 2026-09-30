module top_dut (
    input  wire       clk,
    input  wire       rst_n,
    input  wire [7:0] din,
    output wire [7:0] dout
);
    wire [7:0] alu_out, adder_out, fifo_in, fifo_out;
    alu u_alu (.clk(clk), .rst_n(rst_n), .a(din), .b(8'd1), .y(alu_out));
    adder u_adder_1 (.clk(clk), .rst_n(rst_n), .a(alu_out), .b(8'd2), .sum(adder_out));
    cdc_sync u_cdc (.src_clk(clk), .dst_clk(clk), .rst_n(rst_n), .din(adder_out), .dout(fifo_in));
    fifo u_fifo (.clk(clk), .rst_n(rst_n), .din(fifo_in), .dout(fifo_out));
    assign dout = fifo_out;
endmodule
